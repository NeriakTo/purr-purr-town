import { createElement } from 'react'
import { AppearanceIcon } from './AppearanceIcon.jsx'

export default function LookChoice({ as: Control = 'button', className = '', children, 'aria-pressed': pressed, selected = pressed, ...props }) {
  return createElement(Control, {
    ...props, 'aria-pressed': pressed,
    className: `${className} ppt-look-btn ppt-look-choice${selected ? ' ppt-look-is-selected' : ''}`,
  }, children, selected && (
    <span className="ppt-look-sel-check" aria-hidden="true">
      <AppearanceIcon><path d="M5 12.5l4.5 4.5L19 7.5" /></AppearanceIcon>
    </span>
  ))
}
