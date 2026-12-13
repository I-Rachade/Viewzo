import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OAuth2Client, TokenPayload } from 'google-auth-library';

export interface GoogleIdentity {
  email: string;
  firstName?: string;
}

/**
 * Checks a Google ID token. GOOGLE_CLIENT_IDS lists every client allowed to
 * ask for one (web, Android, iOS), comma separated; the first is the web one.
 */
@Injectable()
export class GoogleIdentityService {
  private readonly client = new OAuth2Client();

  constructor(private readonly config: ConfigService) {}

  /** The web client id, or null while Google sign-in is not set up. */
  webClientId(): string | null {
    return this.clientIds()[0] ?? null;
  }

  async verify(idToken: string): Promise<GoogleIdentity> {
    const audience = this.clientIds();
    if (audience.length === 0) {
      throw new ServiceUnavailableException(
        'La connexion avec Google n’est pas encore disponible',
      );
    }
    let payload: TokenPayload | undefined;
    try {
      const ticket = await this.client.verifyIdToken({ idToken, audience });
      payload = ticket.getPayload();
    } catch {
      throw new UnauthorizedException('Connexion Google refusée, réessaie');
    }
    if (!payload?.email || payload.email_verified !== true) {
      throw new UnauthorizedException(
        'Ce compte Google n’a pas d’adresse e-mail vérifiée',
      );
    }
    return {
      email: payload.email.toLowerCase(),
      firstName: payload.given_name,
    };
  }

  private clientIds() {
    return (this.config.get<string>('GOOGLE_CLIENT_IDS') ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
  }
}
