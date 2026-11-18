import type { ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';

import type {
  ConsultantEmojiPreference,
  ConsultantErrorDetail,
  ConsultantProviderId,
  ConsultantTonePreset,
} from '../../services/admin/consultant.types';
import { Typography } from '../ui';
import { cx } from '../ui/utils/cx';
import localStyles from './company-consultant.module.css';

export const CONSULTANT_PROVIDER_LABEL: Record<ConsultantProviderId, string> = {
  OPENAI: 'OpenAI',
  ANTHROPIC: 'Anthropic',
};

export const CONSULTANT_TONE_LABEL: Record<ConsultantTonePreset, string> = {
  PROFISSIONAL_OBJETIVO: 'Profissional e objetivo',
  CONSULTIVO: 'Consultivo',
  DIDATICO: 'Didático',
  AMIGAVEL: 'Amigável',
  EXECUTIVO: 'Executivo',
  PERSONALIZADO: 'Personalizado',
};

export const CONSULTANT_EMOJI_LABEL: Record<ConsultantEmojiPreference, string> = {
  NONE: 'Não usar emojis',
  MODERATE: 'Usar com moderação',
  FREE: 'Usar livremente',
};

export function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** Mapeia `error.details[{field, issue}]` (422) para mensagens por campo. */
export function fieldErrorsFromDetails(
  details: ReadonlyArray<ConsultantErrorDetail> | undefined,
  messages: Record<string, string>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const detail of details ?? []) {
    if (result[detail.field]) {
      continue;
    }
    result[detail.field] = messages[detail.field] ?? 'Valor inválido.';
  }
  return result;
}

export function NativeSelect({
  invalid = false,
  className,
  ...rest
}: { readonly invalid?: boolean } & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...rest}
      aria-invalid={invalid || undefined}
      className={cx(localStyles.control, invalid && localStyles.controlInvalid, className)}
    />
  );
}

export function NativeTextarea({
  invalid = false,
  className,
  ...rest
}: { readonly invalid?: boolean } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...rest}
      aria-invalid={invalid || undefined}
      className={cx(
        localStyles.control,
        localStyles.textarea,
        invalid && localStyles.controlInvalid,
        className,
      )}
    />
  );
}

type SwitchFieldProps = {
  readonly id: string;
  readonly label: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly hint?: ReactNode;
  readonly onChange: (checked: boolean) => void;
};

/** Interruptor acessível (checkbox nativo com role="switch"). */
export function SwitchField({ id, label, checked, disabled, hint, onChange }: SwitchFieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className={localStyles.switchField}>
      <label className={localStyles.switchRow} htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          role="switch"
          className={localStyles.switchInput}
          checked={checked}
          aria-checked={checked}
          aria-describedby={hintId}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <Typography as="span" variant="label">
          {label}
        </Typography>
      </label>
      {hint ? (
        <Typography as="p" variant="caption" id={hintId} className={localStyles.switchHint}>
          {hint}
        </Typography>
      ) : null}
    </div>
  );
}
