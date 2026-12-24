interface NotificationSwitchProps {
  areOn: boolean;
  onChange: (areOn: boolean) => void;
}

export function NotificationSwitch({ areOn, onChange }: NotificationSwitchProps) {
  return (
    <button type="button" role="switch" className="notification-switch" data-testid="notification-switch" aria-checked={areOn} title="Windows notifications for things that need you" onClick={() => onChange(!areOn)}>
      {areOn ? "Notifications on" : "Notifications off"}
    </button>
  );
}
