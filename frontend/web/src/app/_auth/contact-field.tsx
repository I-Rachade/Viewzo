"use client";

import { parsePhoneNumberFromString } from "libphonenumber-js/min";
import { useState } from "react";
import { fullNumber, PhoneField, showNumber } from "./phone-field";

export type ContactKind = "phone" | "email";

/** The number or e-mail somebody signs in with, kept while switching. */
export function useContact(initial = "", startWith: ContactKind = "phone") {
  const known = initial.includes("@") ? null : parsePhoneNumberFromString(initial);
  const [kind, setKind] = useState<ContactKind>(
    initial ? (initial.includes("@") ? "email" : "phone") : startWith,
  );
  const [country, setCountry] = useState<string>(known?.country ?? "TG");
  const [number, setNumber] = useState(known?.nationalNumber ?? "");
  const [email, setEmail] = useState(initial.includes("@") ? initial : "");
  return {
    kind,
    setKind,
    country,
    setCountry,
    number,
    setNumber,
    email,
    setEmail,
    // As the API reads it.
    value: kind === "phone" ? fullNumber(country, number) : email.trim(),
    ready: !!(kind === "phone" ? number : email).trim(),
  };
}

/** "+228 90 12 34 56", or the e-mail as it is. */
export const showContact = (value: string) =>
  value.includes("@") ? value : showNumber(value);

export function ContactField({
  contact,
}: {
  contact: ReturnType<typeof useContact>;
}) {
  return (
    <>
      <div className="segmented" role="tablist" aria-label="Avec quoi">
        {(["phone", "email"] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={contact.kind === k}
            className={contact.kind === k ? "selected" : ""}
            onClick={() => contact.setKind(k)}
          >
            {k === "phone" ? "Téléphone" : "E-mail"}
          </button>
        ))}
      </div>
      {contact.kind === "phone" ? (
        <PhoneField
          country={contact.country}
          onCountry={contact.setCountry}
          value={contact.number}
          onChange={contact.setNumber}
        />
      ) : (
        <label>
          Ton adresse e-mail
          <input
            type="email"
            autoComplete="email"
            placeholder="toi@exemple.com"
            value={contact.email}
            onChange={(e) => contact.setEmail(e.target.value)}
            required
          />
        </label>
      )}
    </>
  );
}
