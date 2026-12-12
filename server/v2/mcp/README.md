# 小野私用 MCP

網站程序以 `PPT_V2_MCP_HOST`、`PPT_V2_MCP_PORT` 在私用位址另開 Streamable HTTP 監聽。用戶端對 `POST /mcp` 送 JSON-RPC 並帶 `Authorization: Bearer <權杖>`。權杖用 `token-cli.js issue` 發放，整支權杖用 `revoke <token_id>` 撤銷。資料庫只存 SHA-256 雜湊。公開網站維持自己的監聽與路由。

| 工具 | 輸入與回傳 |
|---|---|
| `list_classes` | 無參數。列出授權班、名稱、學年、班級狀態、當期與可用學期。 |
| `get_comments` | `class_id`、`semester`，可指定 `student_id`。讀取已同步的單人評語或全班在籍名冊、評語、鎖定、評量與兩組版本。評語版本為 `rev`、`last_op_id`，評量為 `assessment`、`assessment_rev`、`assessment_last_op_id`。沒有評量時依序回 `{}`、`0`、`null`。已儲存的空字串保留，未儲存的鍵省略。 |
| `get_students` | `class_id`。按座號、學生 ID 列出原名、在籍狀態、分組、不用交的科目 `exempt_subjects`、舊免交規則 `exempt_rules`、`rev` 與 `last_op_id`。 |
| `get_rules` | `class_id`。按 `rule_id` 續頁列出手動與事件規則，含停用。各列包含 `kind`、`event`、現行 `name` 與 `amount`、`icon`、`category`、`enabled`、`rev`、`last_op_id`。 |
| `get_tasks_and_submissions` | `class_id`。按作業、學生及訂正 ID 續頁。作業帶名稱原值 `title`、科目 `subject`、頁碼原值 `page_text`、類型、狀態、發布與截止日、`task_rev`、`task_last_op_id` 及 `assignee_ids`。科目與頁碼可為 `null`，`has_page_text` 表示頁碼是否為非空字串。已知全班指派回 `assignee_ids: null`。匯入作業回有效指派的學生 ID。繳交帶既有狀態、`rev`、`last_op_id`、待審提議及未裁決舊效果。`correction` 有單輪的鍵、狀態、輪次、期限及版本。多輪訂正逐列回傳，同生的作業與繳交欄位會重複。沒有學生繳交或訂正的作業仍有一列。 |
| `get_agent_batches` | `class_id`。回傳近七天成立及仍待確認的 `batches`，依 `effective_at` 由新到舊。各批提供 `batch_id`、`effective_at`、`op_count`、`undone`、`pending_held` 及逐筆 `members`。 |
| `get_transactions` | `class_id`，可指定 `student_id`。按發生時間由新到舊回傳根交易的 ID、學生 ID、類型、原始金額 `amount`、時間、事由、規則及操作 ID，以及 `effective_amount`、`reversed`、`can_correct`。 |
| `get_products` | `class_id`。按商品 ID 回傳商品名稱、圖示、說明、價格與單位、庫存與初始庫存、停用狀態、`rev`、`last_op_id` 及換算點數 `price_points`。 |
| `get_backpacks` | `class_id`，可指定 `student_id`。按座號回傳學生 ID、座號、餘額 `balance` 及 `items`。每件帶物品 ID、商品 ID、商品名稱、持有或已使用狀態、`rev`、`last_op_id`。 |
| `get_class_info` | `class_id`。回傳一列 `class_info`，包含班級 ID、名稱、別名、村長名稱、學年、狀態與版本。 |
| `get_groups` | `class_id`。按小隊鍵續頁回傳 `groups`，包含小隊鍵、名稱、組長 ID 與版本。 |
| `get_announcements` | `class_id`。按公告 ID 續頁回傳 `announcements`，包含 ID、正文、顏色、旋轉、移除狀態與版本，含已移除公告。 |
| `get_seating` | `class_id`。回傳 `seating`，包含尺寸、視角、座位與學生 ID 對照、物件、自訂物件與版本。沒有座位表時回空陣列。 |
| `get_jobs` | `class_id`。按 `job_id` 續頁回傳 `jobs`，含 `title`、`salary`、`icon`、`cycle`、`category`、`enabled`、`assignee_ids`、`is_duty_job`、`rev`、`last_op_id`。村民指派保留原順序。 |
| `get_duties` | `class_id`，可指定 `date`。從新到舊回傳 `duties`，各列含 `date`、`student_ids`、`rev`、`last_op_id`。指定日期時只回該日。 |
| `get_settings` | `class_id`。回傳 `settings`，每個已設定的業務鍵各一列，帶 `key`、完整 JSON `value`、`rev`、`last_op_id`。未設定的鍵與 `agentLimits` 省略。 |
| `submit_operations` | `class_id`、UUID v4 `call_id`、選填 `note`（最多 1000 字）及依序排列的 1～50 筆 `ops`。每筆有 UUID v4 `op_id`、`type`、`payload`。支援設定不用交的科目、評語與評量。改鎖定的欄位要先解鎖。各操作的版本條件見逐項說明。`payroll.run`、`duty.pay` 省略 `expect`。 |

分頁讀取可帶 `limit`（1～100，預設 30）與上頁的 `next_cursor` 作為 `cursor`。每次續頁都重驗權。本文上限 64 KiB，工具資料回應上限 256 KiB，每權杖滾動一分鐘最多 60 次。程序有驗證失敗上限，日誌只留權杖編號、方法或工具、結果與耗時。

批次的 `effective_at` 採新成立成員的最晚成立時間，沒有成立成員時採呼叫時間。`op_count` 是整批撤銷所需的成立筆數。成員提供 `op_id`、`type`、`status`、`code`、`can_undo`。點收另帶 `student_id`、`task_id`、`status_value`，手動加扣分另帶 `student_id`、`amount`，手動規則另帶 `student_id`、`rule_id`，撤銷另帶 `target_op_id` 或 `target_batch_id`。

交易更正成員另帶 `transaction_id`，購買另帶 `student_id`、`product_id`、`item_id`，使用道具另帶 `item_id`，商品存檔或停用另帶 `product_id`。

村莊批次的封存成員另帶 `status_value`，村民成員另帶 `student_id`，改在學狀態另帶 `enrollment_status`。調組另帶 `student_ids`，小隊存檔另帶 `group_key`，公告存檔與移除另帶 `announcement_id`。

規則存檔與停用成員另帶 `rule_id`，職務存檔、停用與指派另帶 `job_id`，設定另帶 `key`。停用職務成立時回 `duty_job_cleared`。值日名單和值日薪資帶 `date`，職務薪資帶 `job_ids` 及有指定的 `pay_date`。發薪成員成立時另帶 `paid_amounts`，逐生列出 `student_id` 和本次帳戶餘額差額 `amount`。

評語、鎖定與評量成員另帶 `student_id`、`semester`。

`get_transactions` 與老師存摺一樣保留舊資料作廢或斷鏈的根交易。這些交易的 `can_correct` 為 `false`。有效金額包含根交易與其更正、沖回差額。`amount`、`effective_amount`、`price`、`price_points` 及 `balance` 為十進位字串。將 `effective_amount` 或 `price_points` 帶回寫入工具時，轉成 JSON 數字。

有序提交點收、加扣分、規則、作業、訂正、點數更正、購買商品、使用道具、商品設定、村莊資料與封存、村民名冊、不用交的科目、小隊、公告與座位表、規則與職務設定、值日生、發放薪資、村莊設定、評語與評量。改鎖定的欄位要先解鎖。座位表同一格不能同時放學生和物件。在家自學的學生不能記訂正。可撤銷本班的單筆操作或小野的整批，回傳逐筆收據。

- `submission.set_status` 帶 `task_id`、`student_id`、`status` 和 `expect: { "rev": 版本 }` 或 `expect: { "after_op": "前一筆操作 ID" }`。建立尚無有效繳交的資料可用 `rev: 0`。可帶 `only_if_no_proposal: true`，有待確認提議時回 `STALE_STATE`。同值點收保留待確認提議，改動狀態會取代提議。
- `points.adjust` 帶 `student_id`、非零整數 `amount`、選填 `reason`。
- `points.apply_rule` 帶 `student_id`、`rule_id`、`rule_version`，從 `get_rules` 的 `rev` 取值。同批重複、當日同生同規則已有未沖回交易，或仍有歷史待確認套用時，該筆回 `INVALID_TRANSITION`。

- `op.undo` 帶 `target_op_id`。可撤銷本班任何操作者的可撤銷操作。在本班查不到目標時回 `SCOPE_FORBIDDEN`，省略 `current`。
- `batch.undo` 帶 `batch_id`、`expect_op_count`（1～50），可撤銷本班由小野成立的批次，包含舊入口成立的批次。兩種撤銷皆省略 `expect`。
- `task.create` 帶作業 ID、名稱、類型、發布日及截止日，可帶頁碼範圍、指派學生與科目 `subject`（1～50 字）。作業帶科目時，不用交這一科的學生記成免交。省略科目就是不分科。省略 `expect`。
- `task.update`、`task.void`、`task.restore` 帶作業 ID 及 `expect`。改作業另帶至少一項要改的欄位。作業發布後不能改科目。作廢另帶 `reverse_effects`。
- `correction.require` 帶訂正、作業與學生 ID，可帶期限與備註。省略 `expect`。在家自學的學生不論有沒有繳交列都會被拒，收據 `current.reason` 是 `home_study`。其他學生已有繳交列且為免交、請假或沒被指派時也會被拒。在學學生沒有繳交列仍可記訂正。
- `correction.mark_returned`、`correction.confirm`、`correction.redo`、`correction.cancel`、`correction.set_due` 帶訂正 ID 及 `expect`。退回重訂另帶新訂正 ID，可帶新期限。取消另帶 `reverse_effects`。改期限另帶 `due_on`。
- `tx.correct` 帶 `transaction_id`、`expect_effective_amount`、整數 `new_amount`（−100000～100000），可帶 `reason`（最多 100 字）。省略 `expect`。要把一筆交易歸零，帶 `new_amount: 0`。`tx.reverse` 回 `FORBIDDEN_ROLE`。
- `shop.purchase` 帶 `student_id`、`product_id`、新 UUID v4 `item_id`、非負的 `expect_price_points`。省略 `expect`。
- `inventory.use` 帶 `item_id`，省略 `expect`。
- `product.save` 帶 `product_id`、`name`（最多 100 字）、`price`、`stock`、`initial_stock`（三欄皆為 0～100000 的整數）、`price_unit`（`point`、`fish`、`cookie`），可帶字串 `icon` 和 `description`。修改帶現行版本 `expect`，新增用新 UUID v4 和 `expect: { "rev": 0 }`。商品存檔是整份覆寫，沒帶的圖示或說明會存成空白。對停用的商品存檔會重新上架。
- `product.retire` 帶 `product_id` 與 `expect`。
- `class.update_info` 改村莊基本資訊，必帶 `name`、`alias`、`teacher_name`、`school_year` 四欄與 `expect`。別名與村長名稱可存空白，讀到 `null` 時送空字串。
- `class.set_status` 帶 `status`（`archived` 封存或 `active` 取消封存）與 `expect`。封存後這班除了取消封存以外的寫入都會被拒。
- `student.add` 帶新 UUID v4 `student_id`、`seat_number`、`name`，可帶 `group_key`。省略 `expect`。
- `student.update_profile` 帶 `student_id`、`expect`，及 `name`、`seat_number`、`avatar` 中至少一欄。只改有帶的欄位，頭像帶 `null` 會清空。
- `student.set_enrollment` 帶 `student_id`、`enrollment_status`（`enrolled`、`home_study`、`transferred` 或 `archived`）與 `expect`。
- `student.set_exempt_rules` 帶 `student_id`、`rules` 與 `expect`。舊的關鍵字免交規則仍可讀寫，發布新作業時不套用。整份取代，空陣列清空。
- `student.set_exempt_subjects` 帶 `student_id`、`subjects` 陣列與 `expect`。科目最多 50 項，每項 1～50 字且不重複。不用交的科目整份取代，空陣列就是清空，只影響之後新發的作業。
- `group.assign_students` 帶 `items`，每筆有 `student_id`、`group_key` 及自己的 `expect`，操作本身省略 `expect`。送 `unassigned` 會變成未分組。
- `group.save` 帶 `group_key`、`name` 與 `expect`，新小隊用 `rev: 0`。沒帶 `leader_student_id` 會保留原組長，帶 `null` 會清空。
- `announcement.save` 帶 `announcement_id`、`text` 與 `expect`，新公告用新 UUID v4 與 `rev: 0`。公告整份覆寫，沒帶的 `color` 或 `rotation` 會存成空白。對已移除的公告存檔會重新貼回。`rotation` 這類數字讀到的是十進位字串，送回時轉成 JSON 數字。
- `announcement.remove` 帶 `announcement_id` 與 `expect`。移除後仍可由 `get_announcements` 讀到原內容及版本。
- `seating.save` 帶 `rows`、`cols`、`view`、`seats`、`objects`、`custom_objects` 六欄與 `expect`，沒有座位表時用 `rev: 0`。六欄整份取代，沒列進 `seats` 的學生會離開座位表，沒帶到的物件會被清掉。

上述十二種村莊操作只能更正。單筆撤銷回 `NOT_UNDOABLE`，整批撤銷會逐筆跳過。封存後以同一操作取消封存，移除公告後以存檔重新貼回。

- `job.save` 帶 `job_id`、`title`（1～100 字）、整數 `salary`（0～100000）、`cycle`（`daily`、`weekly`、`monthly`、`semester`、`once`）及 `expect`。新增用新 UUID v4 和 `rev: 0`。圖示 `icon` 與類別 `category` 可帶字串。職務存檔整份覆寫，省略圖示或類別會清空該欄，讀到 `null` 就省略。存檔保留原村民指派，停用職務存檔後會重新啟用。
- `job.retire` 帶 `job_id` 與 `expect`。停用值日職務會一併清空值日職務設定。要恢復值日職務，先用 `job.save` 重新啟用，再用 `setting.set` 補回原設定。
- `job.set_assignees` 帶 `job_id`、不重複的 `student_ids` 與 `expect`。新名單整份取代現有指派，空陣列會全部清掉。
- `duty.set` 帶日期 `date`、不重複的 `student_ids` 與 `expect`，當日尚無名單用 `rev: 0`。新名單整份取代原名單，空陣列會全部清掉。
- `rule.save` 帶 `rule_id`、`kind`（`manual` 或 `event`）、`name`（1～100 字）、整數 `amount`（−100000～100000）及 `expect`。新增用新 UUID v4 和 `rev: 0`。事件規則帶 `event`（`submission.late`、`submission.missing`、`daily_quest.complete`、`correction.confirmed` 或 `correction.overdue`），手動規則讀到 `event: null` 時省略該欄。規則存檔整份覆寫，可帶字串 `icon` 與 `category`。省略圖示或類別會清空該欄，讀到 `null` 就省略。停用規則存檔後會重新啟用。同一種事件只能有一條啟用中的事件規則，既有規則的種類和事件固定。改事件規則的點數後，後續自動產生的加扣分用新點數。
- `rule.retire` 帶 `rule_id` 與 `expect`。停用後仍能讀到現行資料及版本。
- `setting.set` 帶 `key`、`value` 與 `expect`，尚未設定的鍵用 `rev: 0`。一次換掉整個鍵的值。可改 `currency`、`correctionOverdueGraceDays`、`currentSemester`、`taskTypes`、`ruleCategories`、`semesterPeriods`、`shopMeta`、`dutyJobId`、`schoolCommentClass`、`subjects`。科目清單沒設定時是國語、數學、英語、社會、自然。科目清單最多 50 項，每項 1～50 字且不重複，不能只有空白。小野自動操作上限 `agentLimits` 不在可改的鍵。改小逾期寬限天數後，排程會更早記訂正逾期。
- `comment.save` 至少帶 `observation`、`comment`、`motto` 其中一欄，上限依序是 5000、2000、200 字。空字串會清空對應欄位，省略的欄位保留。要改鎖定文字，先送 `comment.set_lock` 解鎖。
- `comment.set_lock` 同時帶布林 `comment_locked`、`motto_locked`。同批解鎖後可用 `after_op` 接續修改文字。
- `comment_assessment.save` 至少帶一個評量鍵，只寫送來的鍵。`respect`、`cleanliness`、`order`、`courtesy`、`environment` 各有 `_1` 到 `_5`，可填空字串、完全符合、大部分符合、部分符合、待改進。五個同前綴的 `*_suggestion` 及 `group_activity`、`school_service`、`community_service`、`school_performance`、`external_performance` 可填字串，包含空字串。

評語、鎖定與評量都帶 `student_id`、`semester`，學期用兩至三位數年份加 `-1` 或 `-2`。`expect` 用 `rev` 或 `after_op`，新建用 `rev: 0`，評量用獨立的版本。請求本文上限 64 KiB，全班評語需分多次送。這三種操作可用新版本與原值更正。成立收據只有基本欄位，`STALE_STATE` 的 `current` 只有 `student_id`、`semester`、`rev`、`last_op_id`，其他拒絕省略 `current`。
- `payroll.run` 帶至少一筆且不重複的 `job_ids`，可帶 `pay_date` 與布林 `include_legacy_periods`。省略 `expect`。`pay_date` 決定發哪一期，省略時用送出當下的臺灣日期。停用職務、薪資為 0 的一般職務不發也不列。啟用的值日職務回 `duty_job` 跳過。
- `duty.pay` 帶日期 `date`，可帶布林 `include_legacy_periods`。省略 `expect`。沒有值日職務或當日名單空白時回 `INVALID_TRANSITION`。值日職務薪資為 0 時不發也不列。

規則點數、職務薪資讀到的是十進位字串，送回時轉成 JSON 數字。設定值維持原 JSON 型別。套規則加扣分只能用手動規則。

同一期職務薪資或同一天值日薪資發過的村民會跳過，回覆的 `skipped` 列出原因。撤銷後同期可以再發。把薪資交易更正成 0 仍算已發。切換日前的期別預設不發，帶 `include_legacy_periods: true` 才發，舊網站可能已經發過。

兩種發薪可撤銷。規則存檔及停用、職務存檔及停用、村民指派、值日名單及設定只能更正。單筆撤銷回 `NOT_UNDOABLE`，整批撤銷會逐筆跳過。職務停用成立時另回 `result.duty_job_cleared`。發薪結果列出 `paid` 及 `skipped`。七種更正操作版本不符時，`current` 回目標鍵、`rev`、`last_op_id`，職務和規則另回現有的 `value.disabled`。可用相應的讀取工具取得原值再送。

啟用中的職務與規則用現行版本原樣送回時會成立，資料與版本維持原樣。

讀到的舊資料若超過現行長度或範圍（例如公告正文空白、角度超過 360 度），原樣送回會被拒，要先改成合法值再送。

村莊操作成立時回 `op_id`、`status`、`code`、`class_seq`、`replayed`。版本衝突的 `current` 含版本與末筆操作 ID。村莊另回班級 ID 與狀態，村民另回學生 ID、座號、在學狀態與小隊鍵，調組逐位回學生 ID 與小隊鍵，小隊另回小隊鍵與組長 ID，公告另回公告 ID 與移除狀態，座位表只回版本與末筆操作 ID。其他拒絕只有錯誤碼與基本收據欄位。

同一次呼叫若指定同呼叫中的操作或批次為撤銷目標，該筆回 `NOT_FOUND`。同呼叫的其他筆依序處理。撤銷本身不可再撤。仍待老師確認的暫緩批次回 `NOT_UNDOABLE`，放行後可依一般規則撤銷。撤銷讓繳交列變成不參與時，相關學生待確認點收會結束。整批若遇 `STALE_STATE`，回 `current.op_count`。整批撤銷成立時回 `result.items`（`target_op_id`、`code`，衝突時另有 `reason`）及 `warnings`（`code`、`target_op_id`）。

點收、單筆撤銷與整批撤銷成立時，收據的 `result.cancelled_proposal_count` 帶這次結束的學生待確認點收數。整批撤銷回加總，沒有結束任何提議時回 0。

單筆撤銷成立時，`result.target_type` 帶原操作類型，`result.reversal_amounts` 逐生列出非零的帳戶餘額差額，每項只有 `student_id` 與帶正負號的 JSON 數字 `amount`。沒有餘額變動時回空陣列。

新增、修改、作廢、恢復作業及改訂正期限可更正。作廢作業用恢復作業回復。這五種操作用單筆撤銷會回 `NOT_UNDOABLE`，混在整批撤銷時會逐筆跳過。

交易更正、購買及使用道具可撤銷。交易之後又被更正或沖回、購買物品已離開持有狀態、或使用道具的物品已離開已使用狀態時，撤銷回 `UNDO_CONFLICT`，整批撤銷會逐筆跳過。商品存檔與停用可更正，單筆撤銷回 `NOT_UNDOABLE`，整批撤銷會逐筆跳過。停用的商品可存檔重新上架。

`task.void` 成立的收據與 `get_agent_batches` 的作廢成員都帶 `result.reversal_amounts`（逐生的 `{ student_id, amount }`，`amount` 是帳戶餘額的帶號差額，格式同 `points.adjust` 的 JSON 數字）及 `result.cancelled_proposal_count`（取代的待審提議數）。沒有變動時分別回空陣列與 0。作廢時連帶沖回的點數，恢復作業不會補回；要補時依這份清單送加扣分。

收到回應前若斷線，沿用原 `call_id`、各筆 `op_id`、內容與順序重送。回應依輸入順序回 `receipts`，每筆有 `status`、`code`，已保存的收據另帶 `class_seq` 與 `replayed`。版本不符時帶有限的 `current`。作業及訂正的現況僅含目標鍵、版本、末筆操作 ID、狀態及期限，訂正另含輪次。記訂正因在家自學被拒時，`current` 只帶 `reason`。整批無法受理時回 `call_id`、`status`、`code`。成立操作歸 `agent/agent`，可撤銷的操作可由老師用既有撤銷入口處理。MCP 直接成立的操作略過舊 `agentLimits`，歷史暫緩照原流程結清。

五種交易與商店操作成立時回 `op_id`、`status`、`code`、`class_seq`、`replayed`。交易更正遇 `STALE_STATE` 時，`current` 帶 `transaction_id` 及 `effective_amount`。商品存檔或停用遇 `STALE_STATE` 時，`current` 帶 `product_id`、`rev`、`last_op_id` 及 `value` 的停用狀態、價格、價格單位、庫存。在本班找不到該商品版本時，`value` 為 `null`。重送前可用 `get_transactions` 或 `get_products` 重讀現況。其他拒絕只有錯誤碼與基本收據欄位。

## 資料庫授權與鎖順序

網站在資料交易外查核權杖，`last_used_at` 的更新使用獨立交易，須先提交才開始工具讀寫。每個 SQL 讀取入口再次用雜湊查權杖，取權杖班級清單與 `ppt.class_authorizations` 的 agent 授權交集。

寫入交易先對有效權杖取 `FOR SHARE`，再對目標班級取 `FOR UPDATE`，確認班級授權與有效期後執行。撤銷整支權杖的 `UPDATE revoked_at` 與共享鎖互斥。呼叫編號鎖讓不同班級並行重用同一 `call_id` 時回穩定衝突。稽核在批次記錄保留非祕密的 `mcp_token_id`。

## 既有資料庫換版

包 1 已安裝的資料庫，由 `ppt_owner` 在同一交易依序套用 `server/db-v2/sql/` 的下列檔案。新庫則依既有順序執行資料庫與網站狀態安裝器。

1. `091-operation-execution.sql`
2. `191-agent-batch-submit.sql`
3. `999-z-mcp-comment-reads.sql`
4. `999-za-mcp-schoolwork-reads.sql`
5. `335-undo-submissions.sql`
6. `340-undo-operation.sql`
7. `349-mcp-schoolwork-guards.sql` 移除作業與訂正的兩支分支檢查函式。
8. `350-batch-undo.sql`
9. `999-zb-mcp-submit.sql`
10. `999-zc-mcp-agent-batches.sql`
11. `999-zd-mcp-schoolwork-versions.sql`
12. `999-ze-mcp-ledger-shop-reads.sql`

裝過分段換版前一版的資料庫，先重跑第 1 項以更新執行入口，再重跑第 5～12 項，以上在同一交易內完成。

已套用作業版本讀取但尚未更新作業名稱及頁碼的資料庫，第 11 項會更新回傳欄位及執行權限。接著依下節換版交易與商店。

SQL 切換會移除原本接班級陣列的兩支讀取簽名，需和 API 更新安排在同一維護時段。換版前核對既有權杖的班級範圍與寫入用途。

### 從 `7768f50` 換版

由 `ppt_owner` 在同一交易依序重跑 `server/db-v2/sql/` 的五份檔案，再換上使用新工具的網站版本。

1. `091-operation-execution.sql`
2. `340-undo-operation.sql`
3. `999-zb-mcp-submit.sql`
4. `999-zc-mcp-agent-batches.sql`
5. `999-ze-mcp-ledger-shop-reads.sql`

### 從 `bfe0ecc` 換版

由 `ppt_owner` 在同一交易依序重跑 `server/db-v2/sql/` 的三份檔案，再換上使用新工具的網站版本。

1. `091-operation-execution.sql`
2. `999-zc-mcp-agent-batches.sql`
3. `999-zf-mcp-classroom-reads.sql`

### 從 `9505d7f` 換版

資料庫已套用座位表同格檢查時，由 `ppt_owner` 在同一交易依序重跑 `server/db-v2/sql/` 的三份檔案，再換上使用新工具的網站版本。

1. `091-operation-execution.sql`
2. `999-zc-mcp-agent-batches.sql`
3. `999-zh-mcp-payroll-settings-reads.sql`

### 從 `f0c7979` 換版

由 `ppt_owner` 依序套用 `server/db-v2/sql/` 下列檔案，再更新網站並重新載入小野工具。

1. `091-operation-execution.sql`
2. `999-teacher-comment-tags.sql`
3. `999-zc-mcp-agent-batches.sql`
4. `999-zh-mcp-payroll-settings-reads.sql`
5. `999-zi-subject-exemptions.sql`

### 從 `3dcc5ce2` 換版

由 `ppt_owner` 在同一交易依序套用 `server/db-v2/sql/` 下列檔案。提交後更新網站並重新載入小野工具。

1. `091-operation-execution.sql`
2. `999-zc-mcp-agent-batches.sql`
3. `999-zj-mcp-comment-assessments.sql`

### 從 `fa61d49b` 換版

由 `ppt_owner` 在同一交易套用 `server/db-v2/sql/999-zk-correction-home-study.sql`。提交後更新網站並重新載入小野工具。

重套 `999-zi-subject-exemptions.sql` 後，必須在同一交易再套用 `999-zk-correction-home-study.sql`，否則在家自學規則會被蓋回去。
