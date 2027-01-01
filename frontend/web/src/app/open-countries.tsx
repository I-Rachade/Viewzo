"use client";

import { countryName, flagOf, inCountry, useAllowedCountries } from "./country-select";

/**
 * "Disponible au Togo" on the home page, from the countries open in the
 * back-office: it follows each opening without a new release.
 */
export function OpenCountries({ className }: { className?: string }) {
  const codes = useAllowedCountries();
  if (!codes?.length) return null;
  const names = codes.map((c) => `${flagOf(c)}\u00a0${countryName(c)}`);
  const text =
    codes.length === 1
      ? `${flagOf(codes[0])}\u00a0Disponible ${inCountry(codes[0])}`
      : `Disponible : ${names.join(", ")}`;
  return <p className={className}>{text}</p>;
}
