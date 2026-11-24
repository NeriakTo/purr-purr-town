import './nested.css'

// 巢狀確認小框的底部按鈕列與按鈕。呼叫端在 content 裡自己畫，所以可以依自己的狀態停用或啟用按鈕。

// 底部按鈕列：靠右、鈕距 8、和上面的內容距 14。
export function NestedActions({ children }) {
  return <div className="ppt-nested-actions">{children}</div>
}

// 小框裡的按鈕。一般按鈕是 .ppt-button 現在的樣子；primary 是主要按鈕（海洋藍底與框、白字、粗體）；
// 停用時不論一般或主要，都是 .ppt-button 停用的樣子。
export function NestedButton({ primary = false, disabled = false, onClick, children }) {
  return (
    <button
      type="button"
      className={primary ? 'ppt-button ppt-nested-button--primary' : 'ppt-button'}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  )
}
