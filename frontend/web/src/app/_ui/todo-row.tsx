import { Todo, TodoKind } from "@/lib/api";
import { dayTime } from "@/lib/format";
import { IconName } from "../_shell/icons";
import { webLink } from "../_shell/links";
import { LinkButton, Row, Tone } from "./parts";

const TODO_LOOK: Record<TodoKind, [IconName, Tone]> = {
  FIX_POST: ["photo", "refused"],
  CAPTURE: ["up", "pending"],
  SEND_POST: ["link", "accent"],
  FIX_ACCOUNT: ["at", "refused"],
  LIVE_INVITE: ["live", "pending"],
  IDENTITY: ["shield", "accent"],
  PAY_CAMPAIGN: ["card", "pending"],
  FIX_CAMPAIGN: ["megaphone", "refused"],
  FINISH_CAMPAIGN: ["megaphone", "accent"],
  PAY_LIVE: ["card", "pending"],
  OUT_OF_STOCK: ["shop", "pending"],
};

/** The line of something to do, here and on the home pages. */
export function TodoRow({ todo }: { todo: Todo }) {
  const [icon, tone] = TODO_LOOK[todo.kind];
  return (
    <Row
      icon={icon}
      tone={tone}
      title={todo.title}
      detail={
        todo.dueAt ? `${todo.detail} · avant le ${dayTime(todo.dueAt)}` : todo.detail
      }
    >
      <LinkButton href={webLink(todo.link) ?? "/dashboard"}>
        {todo.action}
      </LinkButton>
    </Row>
  );
}
