import { AppearanceIcon } from './AppearanceIcon.jsx'

export default function LookChoice({ className = '', children, 'aria-pressed': pressed, ...props }) {
  return <button {...props} aria-pressed={pressed}
    className={`${className} ppt-look-btn ppt-look-choice${pressed ? ' ppt-look-is-selected' : ''}`}>
    {children}
    {pressed && <span className="ppt-look-sel-check" aria-hidden="true">
      <AppearanceIcon><path d="M5 12.5l4.5 4.5L19 7.5" /></AppearanceIcon>
    </span>}
  </button>
}
