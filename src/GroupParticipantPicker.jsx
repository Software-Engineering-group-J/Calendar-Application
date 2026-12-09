import { useEffect, useId, useRef, useState } from 'react';
import { searchScheduleMembers } from './api.js';

export default function GroupParticipantPicker({ selected, onAdd, onRemove, disabled }) {
  const id = useId();
  const inputRef = useRef(null);
  const activeOptionRef = useRef(null);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [search, setSearch] = useState(null);
  const query = text.trim();

  useEffect(() => {
    if (!open || !query) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      try {
        const accounts = await searchScheduleMembers(query);
        if (current) setSearch({ query, accounts });
      } catch (error) {
        if (current) setSearch({ query, error: error.message });
      }
    }, 200);

    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const result = search?.query === query ? search : null;
  const matches = (result?.accounts ?? []).filter((account) =>
    !selected.some((participant) => participant.accountId === account.id));
  const showSearch = open && !!query && !disabled;
  const showOptions = showSearch && matches.length > 0;

  useEffect(() => {
    if (showOptions) activeOptionRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, showOptions]);

  function add(account) {
    onAdd(account);
    setText('');
    setSearch(null);
    setActiveIndex(-1);
    inputRef.current.focus();
  }

  function handleKeyDown(event) {
    if (event.key === 'Escape' && open && query) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setActiveIndex(-1);
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && query) {
      event.preventDefault();
      setOpen(true);
      if (matches.length) {
        setActiveIndex((index) => event.key === 'ArrowDown'
          ? (index + 1) % matches.length
          : index <= 0 ? matches.length - 1 : index - 1);
      }
    } else if (event.key === 'Enter' && open && query) {
      event.preventDefault();
      if (matches[activeIndex]) add(matches[activeIndex]);
    }
  }

  return (
    <div className="group-picker" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        setOpen(false);
        setActiveIndex(-1);
      }
    }}>
      <label htmlFor={id}>Participants for this event</label>
      <div className="group-picker-field">
        {selected.length > 0 && (
          <ul className="group-chips" aria-label="Selected participants">
            {selected.map((participant) => (
              <li key={participant.id} className="group-chip">
                <span>{participant.name}{!participant.accountId && ' (unlinked)'}</span>
                <button type="button" aria-label={`Remove ${participant.name} from event`} disabled={disabled}
                  onClick={() => {
                    onRemove(participant.id);
                    inputRef.current.focus();
                  }}>
                  <span aria-hidden="true">×</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <input
          id={id}
          ref={inputRef}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showOptions}
          aria-controls={showOptions ? `${id}-options` : undefined}
          aria-activedescendant={showOptions && matches[activeIndex] ? `${id}-option-${activeIndex}` : undefined}
          placeholder="Search StudySync usernames"
          autoComplete="off"
          maxLength={100}
          disabled={disabled}
          value={text}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setText(event.target.value);
            setOpen(true);
            setActiveIndex(-1);
          }}
          onKeyDown={handleKeyDown}
        />
      </div>
      {showOptions ? (
        <ul id={`${id}-options`} className="group-picker-options" role="listbox" aria-label="Matching StudySync accounts">
          {matches.map((account, index) => (
            <li key={account.id} id={`${id}-option-${index}`} role="option"
              aria-selected={index === activeIndex} ref={index === activeIndex ? activeOptionRef : null}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => add(account)}>
              {account.name}
            </li>
          ))}
        </ul>
      ) : showSearch && (
        result?.error ? <p role="alert">{result.error}</p> : (
          <p role="status" className="group-picker-status">
            {!result ? 'Searching…' : result.accounts.length ? 'Matching accounts are already added.' : 'No matching accounts.'}
          </p>
        )
      )}
    </div>
  );
}
