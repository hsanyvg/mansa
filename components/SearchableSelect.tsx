"use client";

import React, { useState, useEffect, useRef, useMemo } from 'react';

export interface SelectOption {
  value: string;
  label: string;
}

interface SearchableSelectProps {
  options: SelectOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  searchable?: boolean;
  clearable?: boolean;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

export default function SearchableSelect({
  options,
  value,
  onChange,
  placeholder = 'اختر...',
  searchPlaceholder = 'ابحث...',
  searchable = true,
  clearable = false,
  disabled = false,
  required = false,
  className = '',
  style
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [search, setSearch] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState<number>(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const isKeyboardNavRef = useRef(false);
  const lastBackspaceRef = useRef<number>(0);

  const displayOptions = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = q
      ? options.filter((o) => o.label.toLowerCase().includes(q))
      : options;
    if (clearable && !q) {
      return [{ value: '', label: placeholder }, ...filtered];
    }
    return filtered;
  }, [options, search, clearable, placeholder]);

  const selectedOption = useMemo(
    () => options.find((o) => o.value === value),
    [options, value]
  );

  // Close when clicking outside
  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setSearch('');
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  // Focus search input (or list) when opened, and highlight current selected item
  useEffect(() => {
    if (open) {
      const idx = displayOptions.findIndex((o) => o.value === value);
      setHighlightedIndex(idx >= 0 ? idx : 0);
      setTimeout(() => {
        if (searchable && searchInputRef.current) {
          searchInputRef.current.focus();
        } else if (listRef.current) {
          listRef.current.focus();
        }
      }, 0);
    }
  }, [open]);

  // Reset highlight to first item when search changes
  useEffect(() => {
    if (open) {
      setHighlightedIndex(0);
    }
  }, [search]);

  const safeHighlightedIndex =
    displayOptions.length > 0
      ? Math.min(Math.max(highlightedIndex, 0), displayOptions.length - 1)
      : -1;

  // Keep highlighted option scrolled into view
  useEffect(() => {
    if (open && safeHighlightedIndex >= 0 && itemRefs.current[safeHighlightedIndex]) {
      itemRefs.current[safeHighlightedIndex]?.scrollIntoView({
        block: 'nearest',
        behavior: 'auto'
      });
    }
  }, [safeHighlightedIndex, open]);

  const selectOption = (opt: SelectOption) => {
    onChange(opt.value);
    setOpen(false);
    setSearch('');
    setTimeout(() => triggerRef.current?.focus(), 0);
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;

    // When closed: Enter / Space opens the dropdown; Arrow keys are left for full-form grid navigation!
    if (!open) {
      if (e.key === 'Enter' || e.code === 'NumpadEnter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(true);
      }
      return;
    }

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (displayOptions.length > 0) {
        setHighlightedIndex((prev) =>
          e.key === 'ArrowDown'
            ? (prev + 1) % displayOptions.length
            : (prev - 1 + displayOptions.length) % displayOptions.length
        );
      }
    } else if (e.key === 'Enter' || e.code === 'NumpadEnter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      if (safeHighlightedIndex >= 0 && displayOptions[safeHighlightedIndex]) {
        selectOption(displayOptions[safeHighlightedIndex]);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      setSearch('');
    } else if (e.key === 'Backspace' && !e.repeat) {
      const now = Date.now();
      if (now - lastBackspaceRef.current <= 380) {
        e.preventDefault();
        e.stopPropagation();
        lastBackspaceRef.current = 0;
        setOpen(false);
        setSearch('');
      } else {
        lastBackspaceRef.current = now;
      }
    }
  };

  const handleOpenKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      isKeyboardNavRef.current = true;
      if (displayOptions.length > 0) {
        setHighlightedIndex((prev) => (prev + 1) % displayOptions.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      isKeyboardNavRef.current = true;
      if (displayOptions.length > 0) {
        setHighlightedIndex((prev) => (prev - 1 + displayOptions.length) % displayOptions.length);
      }
    } else if (e.key === 'Enter' || e.code === 'NumpadEnter') {
      e.preventDefault();
      e.stopPropagation();
      if (safeHighlightedIndex >= 0 && displayOptions[safeHighlightedIndex]) {
        selectOption(displayOptions[safeHighlightedIndex]);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      setSearch('');
      triggerRef.current?.focus();
    } else if (e.key === 'Backspace' && !e.repeat) {
      const now = Date.now();
      if (now - lastBackspaceRef.current <= 380) {
        e.preventDefault();
        e.stopPropagation();
        lastBackspaceRef.current = 0;
        setOpen(false);
        setSearch('');
        triggerRef.current?.focus();
      } else {
        lastBackspaceRef.current = now;
      }
    } else if (e.key === 'Tab') {
      setOpen(false);
      setSearch('');
    }
  };

  return (
    <div
      ref={containerRef}
      style={{ position: 'relative', width: style?.width || '100%', ...style }}
    >
      <div
        ref={triggerRef}
        data-searchable-select-trigger="true"
        data-nav-field="true"
        role="combobox"
        aria-expanded={open}
        aria-disabled={disabled}
        tabIndex={disabled ? -1 : 0}
        className={className}
        onFocus={() => setIsFocused(true)}
        onBlur={() => setIsFocused(false)}
        onClick={() => {
          if (disabled) return;
          if (open) {
            setOpen(false);
            setSearch('');
          } else {
            setOpen(true);
          }
        }}
        onKeyDown={handleTriggerKeyDown}
        style={{
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.55 : 1,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.5rem',
          userSelect: 'none',
          width: '100%',
          boxSizing: 'border-box',
          borderColor: open || isFocused ? 'var(--primary, #8b5cf6)' : undefined,
          boxShadow: open || isFocused ? '0 0 0 3px rgba(139, 92, 246, 0.25)' : undefined
        }}
      >
        <span
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            opacity: selectedOption ? 1 : 0.7
          }}
        >
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <span
          style={{
            fontSize: '0.75em',
            flexShrink: 0,
            transition: 'transform 0.15s ease',
            transform: open ? 'rotate(180deg)' : 'rotate(0deg)'
          }}
        >
          ▼
        </span>
      </div>

      {required && (
        <input
          type="text"
          value={value}
          required
          readOnly
          tabIndex={-1}
          aria-hidden="true"
          style={{ opacity: 0, position: 'absolute', height: 0, width: 0, pointerEvents: 'none' }}
        />
      )}

      {open && !disabled && (
        <div
          ref={listRef}
          tabIndex={searchable ? -1 : 0}
          onKeyDown={handleOpenKeyDown}
          onMouseMove={() => {
            isKeyboardNavRef.current = false;
          }}
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            left: 0,
            right: 0,
            minWidth: '100%',
            background: 'var(--surface, #1e1e2d)',
            border: '1.5px solid var(--primary, #8b5cf6)',
            borderRadius: '10px',
            zIndex: 200,
            maxHeight: '260px',
            overflowY: 'auto',
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.28)',
            outline: 'none'
          }}
        >
          {searchable && (
            <div
              style={{
                padding: '8px',
                position: 'sticky',
                top: 0,
                background: 'var(--surface, #1e1e2d)',
                borderBottom: '1px solid var(--border, rgba(255,255,255,0.1))',
                zIndex: 1
              }}
            >
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={searchPlaceholder}
                style={{
                  width: '100%',
                  padding: '8px 10px',
                  background: 'var(--background, rgba(255,255,255,0.06))',
                  border: '1px solid var(--border, rgba(255,255,255,0.15))',
                  borderRadius: '6px',
                  color: 'var(--text-main, #fff)',
                  outline: 'none',
                  fontSize: '0.9rem',
                  boxSizing: 'border-box'
                }}
              />
            </div>
          )}

          {displayOptions.length === 0 ? (
            <div
              style={{
                padding: '10px 12px',
                color: 'var(--text-muted, rgba(255,255,255,0.5))',
                textAlign: 'center',
                fontSize: '0.9rem'
              }}
            >
              لا توجد نتائج
            </div>
          ) : (
            displayOptions.map((opt, idx) => {
              const isHighlighted = idx === safeHighlightedIndex;
              const isSelected = opt.value === value && opt.value !== '';
              return (
                <div
                  key={`${opt.value}-${idx}`}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => {
                    if (!isKeyboardNavRef.current) {
                      setHighlightedIndex(idx);
                    }
                  }}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectOption(opt);
                  }}
                  style={{
                    padding: '10px 12px',
                    cursor: 'pointer',
                    color: isHighlighted ? 'var(--primary, #7c3aed)' : 'var(--text-main, #fff)',
                    background: isHighlighted
                      ? 'rgba(139, 92, 246, 0.16)'
                      : isSelected
                        ? 'rgba(139, 92, 246, 0.08)'
                        : 'transparent',
                    borderRight: isHighlighted ? '3px solid var(--primary, #7c3aed)' : '3px solid transparent',
                    borderBottom: '1px solid var(--border, rgba(255,255,255,0.05))',
                    fontWeight: isHighlighted || isSelected ? 700 : 500,
                    fontSize: '0.92rem',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    transition: 'background 0.1s ease'
                  }}
                >
                  <span>{opt.label}</span>
                  {isSelected && <span style={{ fontSize: '0.85em', color: 'var(--primary, #7c3aed)' }}>✓</span>}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
