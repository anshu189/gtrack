import { useId, useState } from 'react'
import { TextField } from '@/components/ds'
import { cn } from '@/lib/utils/cn'

/** The usual meal slots, offered as one-tap names. */
const MEAL_NAME_SUGGESTIONS = ['Breakfast', 'Afternoon B.', 'Afternoon Lunch', 'Evening', 'Dinner']

interface MealNameInputProps {
  value: string
  onChange: (value: string) => void
  /** Creates the meal with this name. */
  onCreate: (name: string) => void
}

/**
 * Meal name field with the usual names in a list under it.
 *
 * The list opens when the field is focused and narrows as you type. Tapping a
 * name creates that meal at once, with no Create tap. A name not in the list
 * is still typed and created with Create or Enter, as before.
 */
export const MealNameInput = ({ value, onChange, onCreate }: MealNameInputProps) => {
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)

  const query = value.trim().toLowerCase()
  const matches = MEAL_NAME_SUGGESTIONS.filter((n) => n.toLowerCase().includes(query))
  const showList = open && matches.length > 0

  const create = (name: string) => {
    if (!name.trim()) return
    onCreate(name.trim())
    setOpen(false)
    setActive(-1)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!matches.length) return
      e.preventDefault()
      setOpen(true)
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((i) => (i + step + matches.length) % matches.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      create(showList && active >= 0 ? matches[active] : value)
    } else if (e.key === 'Escape') {
      setOpen(false)
      setActive(-1)
    }
  }

  return (
    <div className="relative">
      <TextField
        label="Meal name"
        isLabelHidden
        value={value}
        onChange={(e) => {
          onChange(e.target.value)
          setOpen(true)
          setActive(-1)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          setOpen(false)
          setActive(-1)
        }}
        onKeyDown={onKeyDown}
        placeholder="Meal name"
        autoComplete="off"
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
        action={{
          label: 'Create',
          onClick: () => create(value),
          disabled: !value.trim(),
        }}
      />

      {showList && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Meal names"
          className="absolute inset-x-0 top-full z-20 mt-2 overflow-hidden rounded-md border border-line bg-surface py-1 shadow-float"
        >
          {matches.map((name, i) => (
            <li
              key={name}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              // Keeps focus in the field, so its blur cannot close the list
              // before the tap lands.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => create(name)}
              onMouseEnter={() => setActive(i)}
              className={cn(
                'cursor-pointer px-4 py-3 subhead text-black',
                i === active ? 'bg-fill-subtle' : 'hover:bg-fill-subtle',
              )}
            >
              {name}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export default MealNameInput
