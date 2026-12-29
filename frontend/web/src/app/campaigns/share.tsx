"use client";

import { useEffect, useState } from "react";
import { reportApi } from "@/lib/api";
import { day, stop } from "@/lib/format";
import { Icon } from "../_shell/icons";
import { CopyButton } from "../_ui/copy";
import { Modal } from "../_ui/modal";
import { Switch } from "../_ui/switch";

/** A link to the report for someone without an account. */
export function ShareReport({
  id,
  title,
  onClose,
}: {
  id: string;
  title: string;
  onClose: () => void;
}) {
  const [amounts, setAmounts] = useState(false);
  const [link, setLink] = useState<{
    amounts: boolean;
    url: string;
    until: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    reportApi.share(id, amounts).then(
      (r) =>
        live &&
        setLink({
          amounts,
          url: `${window.location.origin}/rapport?lien=${r.token}`,
          until: r.expiresAt,
        }),
      (e) => live && setError((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [id, amounts]);

  // While the switch changes, the link of before must not be sent.
  const ready = link?.amounts === amounts ? link : null;
  const text = `Rapport de la campagne « ${title} » : ${ready?.url}`;
  return (
    <Modal title="Partager le rapport" onClose={onClose}>
      <div className="stack">
        <p className="hint">
          Pour ton associé ou ton client. Toute personne qui a le lien voit les
          résultats, sans compte Viewzo.
        </p>
        <div className="switch-line">
          <div>
            <strong>Montrer les montants</strong>
            <span className="hint">Budget, dépenses et coût des vues</span>
          </div>
          <Switch
            label="Montrer les montants"
            checked={amounts}
            onChange={setAmounts}
          />
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {ready ? (
          <>
            <div className="modal-actions">
              <CopyButton text={ready.url} className="">
                Copier le lien
              </CopyButton>
              <a
                className="button secondary"
                href={`https://wa.me/?text=${encodeURIComponent(text)}`}
                target="_blank"
                rel="noreferrer"
              >
                <Icon name="chat" size={18} />
                WhatsApp
              </a>
            </div>
            <p className="hint">
              Le lien marche jusqu’au {stop(day(ready.until))}{" "}
              <a href={ready.url} target="_blank" rel="noreferrer">
                Voir la page, ou l’enregistrer en PDF
              </a>
            </p>
          </>
        ) : (
          !error && <div className="skeleton" />
        )}
      </div>
    </Modal>
  );
}
