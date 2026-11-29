import './nested.css'

// 巢狀確認小框的底部按鈕列與按鈕。呼叫端在 content 裡自己畫，所以可以依自己的狀態停用或啟用按鈕。

// 底部按鈕列：靠右、鈕距 8、和上面的內容距 14。
export function NestedActions({ children }) {
  return <div className="ppt-nested-actions">{children}</div>
}

export function NestedButton({ primary = false, disabled = false, onClick, children, className }) {
  return (
    <button
      type="button"
      className={primary ? 'ppt-button ppt-nested-button--primary' : ['ppt-button', className].filter(Boolean).join(' ')}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  )
}
