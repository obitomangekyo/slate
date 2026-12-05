import { Eye, EyeClosed, Lock } from "iconoir-react";
import { type ComponentProps, useCallback, useState } from "react";
import { useTimeoutFn } from "react-use";
import { PasswordStrengthRing } from "#/components/auth/password-strength-ring";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "#/components/ui/input-group";

// Hide a revealed password again after five seconds for shoulder-surfing protection.
const REVEAL_DURATION_MS = 5_000;

type Props = Omit<ComponentProps<"input">, "type"> & {
  strengthScore?: number;
  strengthLabel?: string;
};

function PasswordInput({ strengthScore, strengthLabel, ...inputProps }: Props) {
  // Keep visibility local to this field; never change the value sent to the form.
  const [isVisible, setIsVisible] = useState(false);
  const [, cancelHide, scheduleHide] = useTimeoutFn(() => setIsVisible(false), REVEAL_DURATION_MS);
  const hasStrength = strengthScore !== undefined;
  const visible = isVisible && !inputProps.disabled;

  const toggleVisibility = useCallback(() => {
    cancelHide();
    if (visible) {
      setIsVisible(false);
      return;
    }

    setIsVisible(true);
    scheduleHide();
  }, [cancelHide, scheduleHide, visible]);

  return (
    <InputGroup>
      <InputGroupAddon align="inline-start" aria-hidden={hasStrength ? undefined : true}>
        {hasStrength ? (
          <PasswordStrengthRing
            {...(strengthScore !== undefined && { score: strengthScore })}
            {...(strengthLabel !== undefined && { label: strengthLabel })}
          />
        ) : (
          <Lock strokeWidth={1.75} />
        )}
      </InputGroupAddon>
      <InputGroupInput {...inputProps} type={visible ? "text" : "password"} />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
          disabled={inputProps.disabled}
          onClick={toggleVisibility}
          size="icon-xs"
        >
          {visible ? <EyeClosed strokeWidth={1.75} /> : <Eye strokeWidth={1.75} />}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}

export { PasswordInput };
