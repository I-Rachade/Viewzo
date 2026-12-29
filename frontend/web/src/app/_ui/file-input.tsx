"use client";

import { useId, useState } from "react";
import { Icon } from "../_shell/icons";

/**
 * Choosing files with French words: the browser's own button speaks the
 * language of the computer.
 */
export function FileInput({
  label,
  hint,
  accept,
  multiple,
  required,
  disabled,
  onFiles,
}: {
  label: string;
  hint?: string;
  accept?: string;
  multiple?: boolean;
  required?: boolean;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
}) {
  const id = useId();
  const [names, setNames] = useState<string[]>([]);
  return (
    <div className="file-input">
      <input
        id={id}
        type="file"
        accept={accept}
        multiple={multiple}
        required={required}
        disabled={disabled}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          setNames(files.map((f) => f.name));
          onFiles(files);
        }}
      />
      <label htmlFor={id}>
        <Icon name="up" size={22} />
        <span>
          <strong>
            {names.length > 1
              ? `${names.length} fichiers choisis`
              : (names[0] ?? label)}
          </strong>
          <small>{names.length ? "Appuie pour changer" : hint}</small>
        </span>
      </label>
    </div>
  );
}
