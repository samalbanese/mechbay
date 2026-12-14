import { useEffect, useRef, useState } from 'react'
import type { Command } from '../flight'
import { matchesWords } from '../flight'

export function CommandPalette({
  commands,
  onChoose,
  onClose
}: {
  commands: Command[]
  onChoose: (command: Command) => void
  onClose: () => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const results = commands.filter((item) =>
    matchesWords(query, item.kind, item.title, item.detail, item.keywords)
  )
  const active = Math.max(0, Math.min(index, results.length - 1))
  useEffect(() => {
    const panel = dialog.current!
    panel.showModal()
    input.current?.focus()
    return () => panel.close()
  }, [])
  useEffect(() => {
    dialog.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active, query])
  function choose(command: Command): void {
    dialog.current?.close()
    onChoose(command)
  }
  return (
    <dialog
      className="command-palette"
      ref={dialog}
      aria-label="Command menu"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div>
        <label className="palette-query">
          <span aria-hidden="true">⌕</span>
          <input
            ref={input}
            value={query}
            role="combobox"
            aria-label="Search commands"
            aria-expanded="true"
            aria-controls="flight-results"
            aria-autocomplete="list"
            aria-activedescendant={results.length ? 'cmd-' + active : undefined}
            placeholder="Search mechs, projects, missions or files…"
            onChange={(e) => {
              setQuery(e.target.value)
              setIndex(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || !results.length) return
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                setIndex(
                  (active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length
                )
              }
              if (e.key === 'Enter' && !e.repeat) {
                e.preventDefault()
                choose(results[active])
              }
            }}
          />
          <kbd>Esc</kbd>
        </label>
        <div id="flight-results" role="listbox" aria-label="Commands">
          {results.map((item, i) => (
            <div
              key={i}
              id={'cmd-' + i}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(item)}
            >
              <b>{item.kind}</b>
              <div>
                <strong>{item.title}</strong>
                <small>{item.detail}</small>
              </div>
              <span aria-hidden="true">{i === active ? '↵' : ''}</span>
            </div>
          ))}
          {!results.length && <p>No matches. Try a project name or “settings”.</p>}
        </div>
        <footer>
          ↑ ↓ Navigate <span>Enter selects · Deployment always needs confirmation</span>
        </footer>
      </div>
    </dialog>
  )
}
