import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { Account } from '../types';

export interface AccountSelectProps {
  id?: string;
  labelId?: string;
  accounts: Account[];
  value: string;
  onChange: (accountId: string) => void;
  placeholder?: string;
  emptyText?: string;
  invalid?: boolean;
}

export function formatAccountBalance(minorUnits: number, currency: string): string {
  const isNegative = minorUnits < 0;
  const absMinor = Math.abs(minorUnits);
  const whole = Math.floor(absMinor / 100);
  const frac = String(absMinor % 100).padStart(2, '0');
  const formattedWhole = whole.toLocaleString('en-US');
  const sign = isNegative ? '-' : '';
  if (currency === 'USD') {
    return `${sign}$${formattedWhole}.${frac}`;
  }
  return `${sign}${formattedWhole}.${frac} ${currency}`;
}

export function AccountSelect({
  id,
  labelId,
  accounts,
  value,
  onChange,
  placeholder = 'Select account',
  emptyText = 'No accounts available',
  invalid = false,
}: AccountSelectProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const transferable = useMemo(
    () => accounts.filter((a) => a.code !== 'SYSTEM:OPENING' && a.kind !== 'Equity'),
    [accounts]
  );

  const selected = useMemo(
    () => transferable.find((a) => a.id === value) ?? null,
    [transferable, value]
  );

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [open]);

  const toggleOpen = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        const idx = transferable.findIndex((a) => a.id === value);
        setActiveIndex(idx >= 0 ? idx : 0);
      }
      return next;
    });
  };

  const handleSelect = (accountId: string) => {
    onChange(accountId);
    setOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (transferable.length === 0) {
      if (e.key === 'Escape') setOpen(false);
      return;
    }

    switch (e.key) {
      case 'Escape':
        e.preventDefault();
        setOpen(false);
        break;
      case 'ArrowDown':
        e.preventDefault();
        if (!open) {
          const idx = transferable.findIndex((a) => a.id === value);
          setActiveIndex(idx >= 0 ? idx : 0);
          setOpen(true);
        } else {
          setActiveIndex((prev) => (prev + 1) % transferable.length);
        }
        break;
      case 'ArrowUp':
        e.preventDefault();
        if (!open) {
          const idx = transferable.findIndex((a) => a.id === value);
          setActiveIndex(idx >= 0 ? idx : transferable.length - 1);
          setOpen(true);
        } else {
          setActiveIndex((prev) => (prev - 1 + transferable.length) % transferable.length);
        }
        break;
      case 'Enter':
      case ' ':
        if (open) {
          e.preventDefault();
          const target = transferable[activeIndex];
          if (target) {
            handleSelect(target.id);
          }
        }
        break;
    }
  };

  return (
    <div className="acct-select" ref={containerRef} onKeyDown={handleKeyDown}>
      <button
        id={id}
        type="button"
        className={`acct-select-trigger${open ? ' is-open' : ''}${invalid ? ' is-invalid' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-labelledby={labelId}
        onClick={toggleOpen}
      >
        {selected ? (
          <span className="acct-select-value">
            <span className="acct-select-code mono">{selected.code}</span>
            <span className="acct-select-bal mono">
              {formatAccountBalance(selected.balanceMinorUnits, selected.currency)}
            </span>
          </span>
        ) : (
          <span className="acct-select-placeholder">{placeholder}</span>
        )}
        <ChevronDown
          size={15}
          className={`acct-select-chevron${open ? ' is-rotated' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <ul
          id={listboxId}
          role="listbox"
          className="acct-select-menu"
          aria-labelledby={labelId}
          aria-activedescendant={
            activeIndex >= 0 && transferable[activeIndex]
              ? `${listboxId}-opt-${transferable[activeIndex].id}`
              : undefined
          }
        >
          {transferable.length === 0 ? (
            <li className="acct-select-empty muted">{emptyText}</li>
          ) : (
            transferable.map((acc, index) => {
              const isSelected = acc.id === value;
              const isActive = index === activeIndex;
              return (
                <li
                  key={acc.id}
                  id={`${listboxId}-opt-${acc.id}`}
                  role="option"
                  aria-selected={isSelected}
                  className={`acct-select-option${isSelected ? ' is-selected' : ''}${
                    isActive ? ' is-active' : ''
                  }`}
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelect(acc.id);
                  }}
                >
                  <div className="acct-opt-left">
                    <span className="acct-opt-code mono">{acc.code}</span>
                    <span className="acct-opt-name">{acc.name}</span>
                  </div>
                  <span className="acct-opt-bal mono">
                    {formatAccountBalance(acc.balanceMinorUnits, acc.currency)}
                  </span>
                </li>
              );
            })
          )}
        </ul>
      )}
    </div>
  );
}
