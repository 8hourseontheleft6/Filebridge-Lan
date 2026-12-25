import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';

interface ModalShellProps {
  title: string;
  description?: string;
  children?: ReactNode;
  footer: ReactNode;
  busy?: boolean;
  onClose: () => void;
}

function ModalShell({ title, description, children, footer, busy = false, onClose }: ModalShellProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const target = dialog?.querySelector<HTMLElement>('input:not([disabled]), .app-dialog-primary:not([disabled]), button:not([disabled])');
    window.requestAnimationFrame(() => target?.focus());
    return () => {
      restoreFocusRef.current?.focus?.();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [busy, onClose]);

  function trapFocus(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Tab') return;
    const focusables = [...(dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [href]',
    ) || [])].filter((item) => item.getClientRects().length > 0);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return createPortal(
    <div
      className="help-overlay app-dialog-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        ref={dialogRef}
        className="help-dialog app-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        onKeyDown={trapFocus}
      >
        <div className="help-head app-dialog-head">
          <div>
            <h2 id={titleId}>{title}</h2>
            {description && <p id={descriptionId}>{description}</p>}
          </div>
          <button
            type="button"
            className="btn btn-icon help-close"
            aria-label="关闭弹窗"
            disabled={busy}
            onClick={onClose}
          >
            <Icon name="close" size={15} />
          </button>
        </div>
        {children && <div className="app-dialog-body">{children}</div>}
        <div className="app-dialog-actions">{footer}</div>
      </section>
    </div>,
    document.body,
  );
}

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  if (!open) return null;
  return (
    <ModalShell
      title={title}
      description={message}
      footer={(
        <>
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>{cancelLabel}</button>
          <button
            type="button"
            className={`btn app-dialog-primary ${danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? '处理中…' : confirmLabel}
          </button>
        </>
      )}
      busy={busy}
      onClose={onCancel}
    />
  );
}

interface PromptDialogProps {
  open: boolean;
  title: string;
  message: string;
  initialValue: string;
  placeholder?: string;
  confirmLabel?: string;
  busy?: boolean;
  maxLength?: number;
  onConfirm: (value: string) => void;
  onCancel: () => void;
}

export function PromptDialog({
  open,
  title,
  message,
  initialValue,
  placeholder,
  confirmLabel = '保存',
  busy = false,
  maxLength = 40,
  onConfirm,
  onCancel,
}: PromptDialogProps) {
  const inputId = useId();
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setValue(initialValue);
      setError('');
    }
  }, [initialValue, open]);

  if (!open) return null;

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const clean = value.trim();
    if (!clean) {
      setError('名称不能为空');
      return;
    }
    onConfirm(clean.slice(0, maxLength));
  };

  return (
    <ModalShell
      title={title}
      description={message}
      footer={(
        <>
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>取消</button>
          <button type="submit" form={inputId} className="btn btn-primary app-dialog-primary" disabled={busy}>
            {busy ? '保存中…' : confirmLabel}
          </button>
        </>
      )}
      busy={busy}
      onClose={onCancel}
    >
      <form id={inputId} className="app-dialog-form" onSubmit={submit} noValidate>
        <label className="field-label" htmlFor={`${inputId}-input`}>设备名称</label>
        <input
          id={`${inputId}-input`}
          className="input"
          value={value}
          maxLength={maxLength}
          placeholder={placeholder}
          disabled={busy}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${inputId}-error` : undefined}
          onChange={(event) => {
            setValue(event.target.value);
            if (error) setError('');
          }}
        />
        {error && <p id={`${inputId}-error`} className="text-error app-dialog-error" role="alert">{error}</p>}
      </form>
    </ModalShell>
  );
}
