export default function CommentStopped({ finished, remaining, person, sent, close }) {
  return <div className="ppt-comments__stopped">
    <p>已完成 {finished} 位</p>
    {person && <p>{person.name} {sent ? '已送出，結果還會回來' : '待送'}</p>}
    <p>還沒輪到的 {remaining} 位沒有送出</p>
    <button type="button" className="ppt-button" onClick={close}>關掉</button>
  </div>
}
