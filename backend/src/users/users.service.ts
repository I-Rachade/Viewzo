import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  IdentityCheckStatus,
  Prisma,
  ProfileType,
  User,
  UserProfile,
  UserRole,
} from '@prisma/client';
import { phoneRequired } from '../auth/phone-verified.guard';
import { CountriesService } from '../countries/countries.service';
import { PrismaService } from '../prisma/prisma.service';

type UserWithProfiles = User & { profiles: UserProfile[] };

// A verified way to reach and identify a person.
export interface Contact {
  kind: 'email' | 'phone';
  value: string;
}

export const ALREADY_REGISTERED =
  'Un compte existe déjà avec cet identifiant, connecte-toi';
export const SIGNUP_CLOSED = 'Viewzo n’est pas encore ouvert dans ton pays';
const CONTACT_TAKEN = 'Cet identifiant est déjà utilisé par un autre compte';

function isUniqueViolation(e: unknown) {
  return (
    e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'
  );
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly countries: CountriesService,
  ) {}

  async findOrCreateByPhone(phone: string, country: string) {
    const existing = await this.prisma.user.findUnique({
      where: { phone },
      include: { profiles: true },
    });
    if (existing) return { user: existing, isNew: false };

    try {
      const user = await this.createRanked(country, {
        phone,
        phoneVerifiedAt: new Date(),
      });
      return { user, isNew: true };
    } catch (e) {
      // Two verifications for the same new phone raced; the other one won.
      if (isUniqueViolation(e)) {
        const user = await this.prisma.user.findUniqueOrThrow({
          where: { phone },
          include: { profiles: true },
        });
        return { user, isNew: false };
      }
      throw e;
    }
  }

  // An e-mail only counts once proven: one typed at a phone sign-up opens
  // nothing and blocks nobody until its code is checked.
  async findByContact(contact: Contact) {
    const user = await this.prisma.user.findUnique({
      where:
        contact.kind === 'email'
          ? { email: contact.value }
          : { phone: contact.value },
      include: { profiles: true },
    });
    if (contact.kind === 'email' && user && !user.emailVerifiedAt) return null;
    return user;
  }

  // Takes an unproven e-mail off whichever account typed it, so that the one
  // proving it (or typing it last) can use it.
  private releaseUnverifiedEmail(email: string, exceptUserId?: string) {
    return this.prisma.user.updateMany({
      where: {
        email,
        emailVerifiedAt: null,
        ...(exceptUserId ? { id: { not: exceptUserId } } : {}),
      },
      data: { email: null },
    });
  }

  // Sign-up with a verified email or phone, a password and a starting role.
  async register(input: {
    contact: Contact;
    country: string;
    // Null for a Google sign-up: it sets one later with "mot de passe oublié".
    passwordHash: string | null;
    role: ProfileType;
    firstName?: string;
    pendingEmail?: string;
  }) {
    const { contact, country, passwordHash, role, pendingEmail } = input;
    const now = new Date();
    const email = contact.kind === 'email' ? contact.value : pendingEmail;
    if (email) await this.releaseUnverifiedEmail(email);
    try {
      return await this.createRanked(country, {
        ...(contact.kind === 'email'
          ? { email: contact.value, emailVerifiedAt: now }
          : {
              phone: contact.value,
              phoneVerifiedAt: now,
              email: pendingEmail,
            }),
        passwordHash,
        firstName: cleanFirstName(input.firstName),
        profiles: { create: { type: role } },
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(ALREADY_REGISTERED);
      throw e;
    }
  }

  // Adds or replaces the email or phone of an existing account.
  async setContact(userId: string, contact: Contact) {
    const now = new Date();
    if (contact.kind === 'email') {
      await this.releaseUnverifiedEmail(contact.value, userId);
    }
    try {
      return await this.prisma.user.update({
        where: { id: userId },
        data:
          contact.kind === 'email'
            ? { email: contact.value, emailVerifiedAt: now }
            : { phone: contact.value, phoneVerifiedAt: now },
        include: { profiles: true },
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(CONTACT_TAKEN);
      throw e;
    }
  }

  private async createRanked(
    country: string,
    data: Omit<Prisma.UserCreateInput, 'country' | 'priorityRank'>,
  ) {
    await this.countries.assertAllowed(country, SIGNUP_CLOSED);
    return this.prisma.$transaction(async (tx) => {
      // Atomic per-country counter: the rank is assigned once and never changes.
      const counter = await tx.countryCounter.upsert({
        where: { country },
        create: { country, lastRank: 1 },
        update: { lastRank: { increment: 1 } },
      });
      return tx.user.create({
        data: { ...data, country, priorityRank: counter.lastRank },
        include: { profiles: true },
      });
    });
  }

  async getById(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: { profiles: true },
    });
    if (!user) throw new NotFoundException();
    return user;
  }

  async activateProfile(userId: string, type: ProfileType) {
    // A verified identity counts for every profile that depends on it.
    const verified =
      type !== ProfileType.PROVIDER &&
      (await this.prisma.identityCheck.count({
        where: { userId, status: IdentityCheckStatus.APPROVED },
      })) > 0;
    await this.prisma.userProfile.upsert({
      where: { userId_type: { userId, type } },
      create: { userId, type, level: verified ? 2 : 1 },
      update: {},
    });
    return this.getById(userId);
  }

  async setFirstName(userId: string, firstName: string) {
    const name = cleanFirstName(firstName);
    if (!name) throw new BadRequestException('Indique ton prénom');
    await this.prisma.user.update({
      where: { id: userId },
      data: { firstName: name },
    });
    return this.getById(userId);
  }

  toView(user: UserWithProfiles) {
    const limit = Number(this.config.get('FOUNDER_BADGE_LIMIT', 1000));
    return {
      id: user.id,
      phone: user.phone,
      email: user.emailVerifiedAt ? user.email : null,
      // Typed at sign-up, not proven yet: the profile offers to confirm it.
      pendingEmail: user.emailVerifiedAt ? null : user.email,
      firstName: user.firstName,
      hasPassword: user.passwordHash !== null,
      // Creators without a verified phone can only look around until they add one.
      phoneRequired: phoneRequired(user),
      country: user.country,
      priorityRank: user.priorityRank,
      isFounder: user.priorityRank <= limit,
      locale: user.locale,
      // Shows the back-office entry to team members.
      isStaff: user.role === UserRole.STAFF && user.staffRole !== null,
      // What the back-office shows this member; null outside the team.
      staffRole: user.role === UserRole.STAFF ? user.staffRole : null,
      createdAt: user.createdAt,
      profiles: user.profiles.map((p) => ({ type: p.type, level: p.level })),
    };
  }
}

/** Trimmed, single spaces, at most 40 characters; null when empty. */
export function cleanFirstName(value: string | null | undefined) {
  const name = value?.replace(/\s+/g, ' ').trim().slice(0, 40);
  return name || null;
}
