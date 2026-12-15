import { useEffect, useRef, useState } from 'react';
import { normalizeClockInput, normalizeClockRangeInput } from './timeInput.js';

function useFormattedInput(value, normalize, placeholder, onChange, required, ariaLabel) {
  const focusedRef = useRef(false);
  const [text, setText] = useState(() => normalize(value) || value || '');

  useEffect(() => {
    if (!focusedRef.current) setText(normalize(value) || value || '');
  }, [normalize, value]);

  return {
    input: <input
      className="form-control"
      type="text"
      inputMode="numeric"
      autoComplete="off"
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={text}
      required={required}
      onFocus={() => { focusedRef.current = true; }}
      onChange={(event) => {
        const nextText = event.target.value;
        const normalized = normalize(nextText);
        setText(nextText);
        event.currentTarget.setCustomValidity(normalized || !nextText.trim()
          ? ''
          : required
            ? '請輸入有效時間，例如 0930。'
            : '請輸入有效時間，例如 0930 或 0930-1030。');
        if (normalized) onChange(normalized);
        else if (!nextText.trim()) onChange('');
      }}
      onBlur={(event) => {
        focusedRef.current = false;
        event.currentTarget.setCustomValidity('');
        const normalized = normalize(text);
        if (normalized) {
          setText(normalized);
          onChange(normalized);
          return;
        }
        if (!text.trim()) {
          setText('');
          onChange('');
          return;
        }
        event.currentTarget.setCustomValidity(required
          ? '請輸入有效時間，例如 0930。'
          : '請輸入有效時間，例如 0930 或 0930-1030。');
      }}
    />,
  };
}

export function TimeInput({ value = '', onChange, required = false, ariaLabel = '時間' }) {
  const { input } = useFormattedInput(value, normalizeClockInput, '0930', onChange, required, ariaLabel);
  return input;
}

export function TimeRangeInput({ value = '', onChange, required = false, ariaLabel = '起訖時間' }) {
  const { input } = useFormattedInput(value, normalizeClockRangeInput, '0930-1030', onChange, required, ariaLabel);
  return input;
}
