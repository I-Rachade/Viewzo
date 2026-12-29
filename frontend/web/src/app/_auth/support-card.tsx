import { supportLink } from "@/lib/legal";
import { Badge } from "../_ui/parts";

/**
 * Writing to the team on WhatsApp. Shows nothing until the team's number is
 * known (SUPPORT_WHATSAPP in src/lib/legal.ts).
 */
export function SupportCard({
  title,
  text,
  message,
}: {
  title: string;
  text: string;
  // Already typed in the message.
  message: string;
}) {
  const href = supportLink(message);
  if (!href) return null;
  return (
    <a className="support-card" href={href} target="_blank" rel="noreferrer">
      <Badge icon="chat" />
      <span>
        <strong>{title}</strong>
        <small>{text}</small>
      </span>
    </a>
  );
}
