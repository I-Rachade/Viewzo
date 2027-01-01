"use client";

import {
  getCountryCallingCode,
  parsePhoneNumberFromString,
  type CountryCode,
} from "libphonenumber-js/min";
import { useId } from "react";
import { CountrySelect, useSignUpCountries } from "../country-select";

function callingCode(country: string) {
  try {
    return getCountryCallingCode(country as CountryCode);
  } catch {
    return "";
  }
}

/** "+22890123456" → "+228 90 12 34 56". */
export function showNumber(e164: string) {
  const text = parsePhoneNumberFromString(e164)?.formatInternational() ?? e164;
  // Never cut over two lines.
  return text.replace(/ /g, "\u00a0");
}

/** "+228 •• •• 45 67": enough to recognise one's own number, not to copy it. */
export function maskNumber(e164: string) {
  const parsed = parsePhoneNumberFromString(e164);
  const digits = (parsed?.nationalNumber ?? e164.replace(/\D/g, "")).toString();
  const end = digits.slice(-4);
  const hidden = Math.max(0, digits.length - 4);
  const dots = Array.from({ length: Math.ceil(hidden / 2) }, () => "••");
  return [parsed ? `+${parsed.countryCallingCode}` : null, ...dots, end.slice(0, 2), end.slice(2)]
    .filter(Boolean)
    .join("\u00a0");
}

/** The number as the API reads it: typed with +/00 as is, else with the country's code. */
export function fullNumber(country: string, value: string) {
  const typed = value.trim();
  if (typed.startsWith("+") || typed.startsWith("00")) return typed;
  const code = callingCode(country);
  return code ? `+${code} ${typed}` : typed;
}

// Country (flag) and number, the country's code shown in front of it.
export function PhoneField({
  label = "Ton numéro",
  country,
  onCountry,
  value,
  onChange,
}: {
  label?: string;
  country: string;
  onCountry: (code: string) => void;
  value: string;
  onChange: (value: string) => void;
}) {
  const code = callingCode(country);
  const labelId = useId();
  const countries = useSignUpCountries();
  return (
    <div className="phone-field">
      <span className="phone-label" id={labelId}>
        {label}
      </span>
      <div className="phone-row">
        <CountrySelect
          value={country}
          onChange={onCountry}
          options={countries ?? undefined}
          required
        />
        <div className="phone-input">
          {code && !value.trim().startsWith("+") && (
            <span className="phone-code">+{code}</span>
          )}
          <input
            type="tel"
            inputMode="tel"
            autoComplete="tel-national"
            aria-labelledby={labelId}
            placeholder={country === "TG" ? "90 12 34 56" : "Ton numéro"}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            required
          />
        </div>
      </div>
    </div>
  );
}
