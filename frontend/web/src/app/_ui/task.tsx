import { CampaignFile, CampaignBrief, SocialNetwork } from "@/lib/api";
import { Icon, IconName } from "../_shell/icons";

export const NETWORK_ICONS: Partial<Record<SocialNetwork, IconName>> = {
  TIKTOK: "play",
  YOUTUBE: "play",
  INSTAGRAM: "photo",
  SNAPCHAT: "photo",
  WHATSAPP_STATUS: "chat",
  TELEGRAM: "chat",
};

/** The campaign's first picture, else the network's sign. */
export function TaskThumb({
  files = [],
  network,
  closed,
}: {
  files?: CampaignFile[];
  network: SocialNetwork;
  closed?: boolean;
}) {
  const picture = files.find((f) => f.purpose === "ASSET" && f.kind === "IMAGE");
  return (
    <span className={`thumb${closed ? " closed" : ""}`} aria-hidden="true">
      {picture ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={picture.url} alt="" loading="lazy" />
      ) : (
        <Icon name={NETWORK_ICONS[network] ?? "at"} size={24} />
      )}
    </span>
  );
}

const FILE_NAMES = {
  IMAGE: "Image",
  VIDEO: "Vidéo",
  AUDIO: "Son",
  PDF: "Document",
} as const;

/** What the brand gave to post: files, then links to a shared folder. */
export function Downloads({ brief }: { brief: CampaignBrief }) {
  const files = [...brief.files].sort((a, b) =>
    a.purpose.localeCompare(b.purpose),
  );
  if (!files.length && !brief.assetUrls.length) return null;
  return (
    <div className="downloads">
      {files.map((f) => (
        <a
          key={f.id}
          className="button secondary small"
          href={f.url}
          target="_blank"
          rel="noreferrer"
          title={f.name}
        >
          <Icon name="down" size={17} />
          {f.purpose === "BRIEF" ? "Consignes" : FILE_NAMES[f.kind]}
          {files.filter((o) => o.kind === f.kind && o.purpose === f.purpose)
            .length > 1 &&
            ` ${
              files
                .filter((o) => o.kind === f.kind && o.purpose === f.purpose)
                .indexOf(f) + 1
            }`}
        </a>
      ))}
      {brief.assetUrls.map((url, i) => (
        <a
          key={url}
          className="button secondary small"
          href={url}
          target="_blank"
          rel="noreferrer nofollow"
        >
          <Icon name="link" size={17} />
          Dossier{brief.assetUrls.length > 1 ? ` ${i + 1}` : ""}
        </a>
      ))}
    </div>
  );
}

/** What the brand expects, in the order one needs it. */
export function BriefLines({ brief }: { brief: CampaignBrief }) {
  const length =
    brief.minDurationSec && brief.maxDurationSec
      ? `${brief.minDurationSec} à ${brief.maxDurationSec} secondes`
      : brief.maxDurationSec
        ? `${brief.maxDurationSec} secondes au plus`
        : brief.minDurationSec
          ? `${brief.minDurationSec} secondes au moins`
          : null;
  const lines: [string, string | null | undefined, string?][] = [
    ["Message", brief.keyMessage],
    ["À montrer", brief.mandatoryElements.join(", "), "do"],
    ["À éviter", brief.forbiddenElements.join(", "), "dont"],
    ["Le produit", brief.productDetails],
    ["À la fin, dis", brief.callToAction],
    ["Durée", length],
    ["Ton", brief.tone],
    ["Son", brief.sound],
    ["Légende", brief.caption],
  ];
  return (
    <dl className="brief">
      {lines
        .filter(([, text]) => text)
        .map(([name, text, kind]) => (
          <div key={name} className={kind}>
            <dt>{name}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      {brief.examples.length > 0 && (
        <div>
          <dt>Exemples</dt>
          <dd>
            {brief.examples.map((url, i) => (
              <a key={url} href={url} target="_blank" rel="noreferrer nofollow">
                Exemple {i + 1}
              </a>
            ))}
          </dd>
        </div>
      )}
    </dl>
  );
}
