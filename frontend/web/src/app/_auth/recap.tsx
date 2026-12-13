import { Icon } from "../_shell/icons";

// What the person already gave (number, e-mail), with a way back to change it.
export function Recap({
  text,
  onChange,
}: {
  text: string;
  onChange?: () => void;
}) {
  return (
    <p className="signup-recap">
      <Icon name="check" size={18} />
      <span>{text}</span>
      {onChange && (
        <button type="button" className="link" onClick={onChange}>
          Modifier
        </button>
      )}
    </p>
  );
}
