# 舊班資料匯入

`importConvertedClass(client, converted, options)` 接受 `server/migration/convert.js` 的回傳值。先用 `planImport(converted, options)` 在記憶體裡驗證並對照，通過後才進入資料庫。呼叫端須提供一條由這次匯入獨占、尚未開始交易的 PostgreSQL 連線，以 `ppt_owner` 身分執行。程式沿用連線身分。

| 參數 | 有效值 |
| --- | --- |
| `teacherId` | 非空字串，用於登記班級擁有者。 |
| `classStatus` | `active` 或 `archived`。 |
| `schoolYear` | 選填，1 至 20 字。省略或帶 `null` 時，班級列存 SQL NULL。 |
| `alias` | 選填，0 至 100 字。省略或帶 `null` 時，班級列存 SQL NULL。 |
| `mode` | 選填，`trial`（預設試匯）或 `formal`（正式匯入）。試匯會把候選當未裁決匯入。正式匯入遇任何候選即拒絕整班。 |

匯入班級、擁有者、批次、學生、點數帳戶與交易，包含轉換器產生的期初調整。來源快照保留完整原始資料。

同時匯入小組、公告、座位、評語、作業、繳交、歷史效果、規則、規則版本、一般設定、商品、背包、職務、值日及值日職務設定。成功匯入的 `counts` 有二十個表名，含零筆。每班都有一列座位資料。

## 回傳與診斷

回傳 `{ status, batch_id, class_id, errors, notices, counts }`。前置檢查若無法取得編號，對應欄位回 `null`。

| 狀態 | 說明 |
| --- | --- |
| `imported` | 已提交。 `counts` 以表名為鍵，保存實際寫入筆數，含零筆。 |
| `already_imported` | 既有班級的批次編號及匯入版本相同。本次寫入筆數為空物件。 |
| `rejected` | 驗證、既有班級批次或匯入版本衝突，或提交前核對未通過。 `counts` 是空物件。 |

`errors` 與 `notices` 的項目形狀均為 `{ code, path, value }`。來源位置使用 JSON Pointer，`''` 指向來源根節點，參數位置使用 `/options/...`。回傳提示依序包含轉換提示與匯入提示。轉換錯誤可查 `converted.errors`。資料庫權限、SQL 執行等例外會拋出原錯誤，讓呼叫端讀取 PostgreSQL 結束碼。

| 錯誤碼 | 觸發條件 |
| --- | --- |
| `NOT_READY_FOR_IMPORT` | 轉換報告的 `ready_for_import` 非 `true`。 |
| `CONVERTER_VERSION_MISMATCH` | 轉換報告版本與目前 `CONVERTER_VERSION` 不同。 |
| `INVALID_CLASS_COUNT` | 班級列數非一。 |
| `CLASS_ID_MISMATCH` | 任一轉換列的 `class_id` 與班級編號不符。 |
| `INVALID_TEACHER_ID` | 擁有者編號缺漏、為空字串或型別不合。 |
| `INVALID_CLASS_STATUS` | 班級狀態不合法。 |
| `INVALID_SCHOOL_YEAR` | 選填學年的型別或字數不合。 |
| `INVALID_ALIAS` | 選填班級別名的型別或字數不合。 |
| `INVALID_IMPORT_MODE` | 程式入口收到的模式無效。命令列參數無效時回 `IMPORT_ARGUMENTS_INVALID`。 |
| `INVALID_CLASS_NAME` | 班名缺漏、為空字串或型別不合。 |
| `INVALID_CLASS_TEACHER` | 來源老師名稱既非字串也非空值。 |
| `CLASS_ALREADY_EXISTS` | 已有同版本的不同批次，或已有班級而無批次。 `value` 為班級編號。 |
| `IMPORTER_VERSION_CONFLICT` | 同班已有匯入批次且版本不同。同批與異批均拒絕，`value` 為既有匯入版本。 |
| `INVALID_STUDENT_NAME` | 學生姓名缺漏、為空字串或型別不合。 |
| `INVALID_AVATAR` | 頭像非空值且型別或字數不合。 |
| `INVALID_ENROLLMENT_STATUS` | 在學狀態非 `enrolled` 或 `home_study`。 |
| `INVALID_LEGACY_EXEMPT_RULES` | 舊形狀已提供的 `keywords` 或 `taskTypes` 欄位不是陣列。 |
| `INVALID_SEAT_NUMBER` | 座號格式不合法，或轉成整數後超出 1 至 999。 |
| `INVALID_TRANSACTION_TIMESTAMP` | 交易提交或歸屬時間無法解析。路徑指向來源的 `date`，`value` 為計畫收到的時間值。 |
| `CORRECTION_ROOT_INVALID` | 更正的根為空、找不到同班同生的交易，或指向更正、沖回或失聯更正。路徑指向該筆更正，`value` 包含 `transaction_id` 和 `root_transaction_id`。 |
| `DUPLICATE_SEAT_NUMBER` | 同班在學或在家自學的學生座號重複。每組一筆，`value` 含整數 `seat_number` 及 `student_paths`。 |
| `ACCOUNT_TOTAL_MISMATCH` | SQL 核對發現學生缺帳戶，或餘額／累計不等於交易加總。 `value` 為學生編號。 |
| `INVALID_EFFECT_SUBMISSION` | 歷史效果指不到同班、同作業、同學生的繳交。 |
| `DUPLICATE_EFFECT_SUBMISSION` | 同一筆繳交被多列歷史效果指到。 |
| `INVALID_EFFECT_ID` | 效果編號不是 64 字元小寫十六進位。 |
| `DUPLICATE_EFFECT_LINEAGE` | 同一班有重複的效果接替鏈編號。 |
| `UNRULED_EFFECT_CANDIDATE` | 正式模式遇到候選。每筆候選各回一筆錯誤，整班零列。 |
| `WRITTEN_EFFECTS_MISMATCH` | 提交前的實寫效果筆數或狀態與計畫不符。 `value` 含預期筆數及實際的總筆數、未裁決筆數、有效筆數。 |
| `MISSING_RULE_EFFECTIVE_DATE` | `/decisions/cutoverDate` 缺少有效切換日，無法設定規則版本生效時間。匯入在對照階段整班拒絕。 |
| `INVALID_MANUAL_RULE` | 手動規則名稱缺漏、型別或長度不合，金額不是介於 -100000 至 100000 的整數，或圖示、分類既非字串也非空值。 |
| `INVALID_EVENT_RULE_AMOUNT` | 來源明示的自動化金額不是介於 -100000 至 100000 的整數。 |
| `DUPLICATE_IMPORTED_RULE` | 同一匯入計畫內規則編號重複。 |
| `INVALID_IMPORTED_SETTING` | 來源設定的形狀、費率或日曆日期不合法。路徑指向來源設定鍵。 |
| `INVALID_IMPORTED_SEMESTER` | 轉換結果的目前學期不符合兩或三位數學年及 `-1`、`-2` 學期尾碼。 |
| `WRITTEN_RULE_VERSIONS_MISMATCH` | 提交前查到有規則目前版本非 1，或版本列並非僅有第 1 版。 `value` 為規則編號。 |
| `WRITTEN_RULE_EVENTS_MISMATCH` | 提交前查到同班同事件有多條規則。 `value` 為事件代號。 |
| `INVALID_IMPORTED_PRODUCT` | 商品文字型別、價格、價格單位、庫存或初始庫存不合。 |
| `INVALID_IMPORTED_INVENTORY_TEXT` | 背包快照的品名或圖示既非字串也非空值。 |
| `INVALID_IMPORTED_INVENTORY_STUDENT` | 背包物品指不到同班匯入的學生。 |
| `INVALID_IMPORTED_INVENTORY_PRODUCT` | 轉換後的背包物品指不到同班計畫寫入的商品。來源若指不到任何商品，轉換器先回 `ORPHAN_PRODUCT`。 |
| `IGNORED_INVENTORY_PRODUCT` | 背包只連到被略過的舊商品清單，整班保留待確認。 |
| `LEGACY_STORE_ITEMS_NEEDS_RULING` | 來源只有 `storeItems`，舊班級載入與設定還原所採用的商品不同，整班保留待確認。 |
| `INVALID_IMPORTED_JOB` | 職務的來源編號、職稱、薪資、週期、圖示或分類不合法。 |
| `DUPLICATE_IMPORTED_JOB` | 同班職務目標編號重複。 |
| `INVALID_IMPORTED_JOB_REFERENCE` | 指派找不到同班計畫寫入的職務。 |
| `INVALID_IMPORTED_JOB_ASSIGNEE` | 指派找不到同班計畫寫入的學生。 |
| `DUPLICATE_IMPORTED_JOB_ASSIGNEE` | 同一職務的名單內有重複學生，路徑指向重複項。 |
| `INVALID_IMPORTED_DUTY` | 同班值日超過一列，或日期、名單、已付旗標不合法。 |
| `INVALID_IMPORTED_DUTY_STUDENT` | 值日名單找不到同班計畫寫入的學生。 |
| `DUPLICATE_IMPORTED_DUTY_STUDENT` | 值日名單內有重複學生，路徑指向重複項。 |
| `INVALID_IMPORTED_DUTY_JOB` | 值日職務設定找不到同班計畫寫入的職務。 |

| 提示碼 | 觸發條件 |
| --- | --- |
| `CLASS_NAME_TOO_LONG` | 班名超過 100 字。 |
| `STUDENT_NAME_TOO_LONG` | 學生姓名超過 100 字。 |
| `GROUP_KEY_TOO_LONG` | 小組鍵超過 50 字。 |
| `MISSING_SEAT_NUMBER` | 舊版 `number` 缺值或為 null，座號存空值。 |
| `LEGACY_EXEMPT_RULES_EXPANDED` | 舊免交規則展開為陣列。 `value` 為展開筆數。 |
| `TOO_MANY_EXEMPT_RULES` | 同一學生的免交規則超過 50 筆。 `value` 為筆數。 |
| `EXEMPT_RULE_TEXT_TOO_LONG` | 免交規則的關鍵字或任務類型超過 50 字。 |
| `TRANSACTION_REASON_MISSING` | 來源省略理由，存空字串，`value` 為 null。 |
| `TRANSACTION_REASON_TOO_LONG` | 理由超過 100 個 Unicode 字元，保留原文，`value` 為字元數。 |

兩種理由提示的路徑都指向來源的 `reason`，並保存於批次的 `import_notices`。

無時區的交易日期與時間依臺灣時間解讀，有時區的字串依其位移解讀。更正的 `effective_at` 沿用根交易的歸屬時間，`occurred_at` 保存更正發生的時間。學期沿用轉換器依臺灣日期算出的值。

## 逐欄對照

| 目標表 | 欄位 | 來源或固定值 |
| --- | --- | --- |
| `classes` | `class_id` | `rows.classes[0].id`，沿用轉換的 64 字元編號。 |
| | `name`、`teacher` | `rows.classes[0].name`、`.teacher`。 |
| | `school_year`、`alias`、`status` | `options.schoolYear`、`.alias`、`.classStatus`。 |
| | `cutover_date` | `rows.migration_batches[0].cutover_date`。 |
| | `class_seq`、`rev`、`last_op_id` | 0、1、SQL NULL。 |
| `class_ownership` | `class_id`、`teacher_id` | 同一班級編號、`options.teacherId`。 |
| `migration_batches` | `class_id`、`batch_id` | `rows.migration_batches[0].class_id`、`.id`。 |
| | `converter_version`、`source_hash`、`decisions`、`cutover_date`、`validation_errors` | 批次列的同名欄位。 |
| | `importer_version` | `v2-import-r8`（`IMPORTER_VERSION`）。 |
| | `converter_notices` | `converted.report.notices`。 |
| | `import_notices` | 匯入對照產生的提示。 |
| | `import_options` | 已提供的四個已知匯入參數，保留顯式 null。 |
| | `legacy_link_rulings` | SQL NULL。 |
| | `source_snapshot` | `rows.migration_sources[0].raw`，完整來源。 |
| | `imported_at` | PostgreSQL 的 `clock_timestamp()`。 |
| `students` | `class_id`、`student_id`、`name`、`enrollment_status` | `rows.students` 的 `class_id`、`id`、`name`、`enrollment_status`。 |
| | `avatar` | 來源字串存 JSONB 字串，空值存 SQL NULL。 |
| | `group_key` | `rows.students[].group_key`。 `unassigned` 或 null 存 SQL NULL。 |
| | `seat_number` | `rows.students[].seat_number`（舊 `number`）。整數直接用，純數字字串去除前後空白後轉整數，null 存 SQL NULL。 |
| | `exempt_rules` | 同一學生的 `rows.exempt_rules`。陣列形狀按來源序號排列，每項取 `keyword`、`taskType`。舊形狀依 `migrateExemptRules` 先走 `keywords`，再配對每個 `taskTypes`。 |
| | `rev`、`last_op_id` | 1、SQL NULL。 |
| `accounts` | `class_id`、`student_id` | 同一班級編號及學生編號，每位學生一列。 |
| | `balance`、`total_earned` | 同一學生的 `rows.accounts` 同名欄位。 |
| | `rev`、`last_op_id` | 1、SQL NULL。 |
| `transactions` | `transaction_id` | `rows.transactions[].id`，64 字元。 |
| | `class_id`、`student_id`、`kind`、`amount`、`earned_delta` | 轉換列的同名欄位。 |
| | `root_transaction_id`、`corrected_transaction_id`、`chain_broken`、`voided` | 轉換列的同名欄位。 |
| | `transaction_type`、`legacy_semantics`、`semester`、`source_path`、`batch_id` | 轉換列的同名欄位。 |
| | `occurred_at`、`effective_at` | 由轉換器的 `taipeiTimestamp` 解讀後以 UTC 瞬間寫入。空的 `effective_at` 存 SQL NULL。 |
| | `reason` | 轉換列的字串照存，省略時存空字串。 |
| | `legacy_id` | 轉換列的舊編號保留原字串或數字型別，寫成 JSONB。期初調整存 SQL NULL。 |
| | `origin` | `migration`。 |
| | `op_id`、`restored_from_transaction_id`、`rule_id`、`rule_rev` | SQL NULL。 |

轉換器帳戶列的 `ledger_sum`、`total_earned_source`、`legacy_earned_recomputed`、`earned_delta_sum` 是轉換時的算式欄。交易的 `balance_after` 與 `raw` 也只用於轉換，原始資料可查批次的來源快照。

轉換器在餘額或累計有差額時為該生補一筆期初調整。這筆的 `kind` 為 `migration_opening_adjustment`，`transaction_type` 為 `opening_adjustment`，理由是「轉換期初調整」，來源路徑以 `/bank` 結尾。`occurred_at` 是切換日的臺灣時間零時，`effective_at`、`semester` 和 `legacy_id` 皆存 SQL NULL。

排程授權由匯入完成後的補登程序處理。批次表遵循安裝時 `ppt` 全表讀取授權，`ppt_web` 與 `ppt_backup` 的資料庫連線可讀來源快照。正式匯入前應確認這兩個資料庫角色的資料存取範圍。

## 交易與退回

每班使用一筆 READ COMMITTED 交易。開啟交易後，先拿和 OP-01 相同的 `ppt.class.create:` 班級鎖，再查既有班級與批次。同一班、同版同批次回 `already_imported`，即使呼叫端改傳選填參數，仍保留上次資料。同班的既有批次匯入版本不同時優先回 `IMPORTER_VERSION_CONFLICT`，包含既有 r7 班級重送到 r8 的情況。同版異批或班級已存在但缺批次時回 `CLASS_ALREADY_EXISTS`。兩種拒絕均退回交易，`counts` 為空。新班依序寫班級、擁有者、批次、學生、帳戶，直接寫入資料列，毋須執行操作、發動獎懲或推進班級序號。

帳戶之後、寫小組之前，先寫點數交易，再依序寫小組、公告、座位、評語、作業、繳交、效果、規則、規則版本、設定、商品、背包、職務、值日及值日職務設定。從作業到值日各以最多 500 列一批寫入，值日職務設定另寫單列，並併入 `settings_entries` 筆數。二十張表一起提交或退回。交易指向帳戶的外鍵立即檢查，指向同表交易的三條外鍵及規則指向目前版本的外鍵在 `COMMIT` 檢查。

提交前於同一交易查重複座號和帳戶。重複僅計 `enrolled`、`home_study` 且座號非空的學生。帳戶的餘額與累計分別比對該生交易的 `amount`、`earned_delta` 合計，沒有交易時以 0 核對。任何一項不符即退回整班。預檢拒絕或 SQL 例外時，新班在所有表都為零列。SQL 例外在回滾後向呼叫端拋出。

對照與提交前都檢查更正的根。每筆更正必須直接指到同班同一學生的根交易，連到另一筆更正會退回整班。

提交前同時核對該班效果的總筆數與未裁決筆數，兩個值都須等於計畫筆數，有效效果須為零筆。

規則與版本寫入後，提交前核對每條規則只有第 1 版，同班每個事件至多一條規則。

交易表只能新增。含交易的班級提交後無法用 SQL 刪除，只能還原或重建資料庫。追加限制見 `server/db-v2/sql/030-ledger.sql:68-70`，退回時持續啟用觸發程序。

- 本機的一次性資料庫可刪除容器後重建。
- 測試環境可用 `docker compose down -v` 移除該環境的資料卷，再重跑 setup。
- 正式切換前先做整庫快照。如需退回，從快照還原資料庫。

匯入後，OP-26、OP-27 可依既有操作規則從匯入的根交易或更正定位整條更正鏈。期初調整回 `TX_NOT_REVERSIBLE`。匯入本身沒有對應的操作紀錄，OP-50 以匯入交易或批次編號作為目標時回 `NOT_FOUND`。

## 教室資料逐欄對照

小組、公告、座位及評語的 `class_id` 都取同班編號，`rev` 是 1，`last_op_id` 是 SQL NULL。匯入對照按 Unicode 字元數檢查文字。轉換器放行的空值依各欄缺值規則處理。

### 小組與公告

| 目標表 | 欄位 | 來源或固定值 |
| --- | --- | --- |
| `groups` | `group_key` | `rows.groups[].group_key`。略過 `unassigned`，學生所屬但沒有別名的組也不補列。 |
| | `name` | `.raw` 去除前後空白後仍非空的字串照存原值，其餘用 `<鍵> 小隊`。 |
| | `leader_student_id` | SQL NULL。 |
| `announcements` | `announcement_id` | `rows.announcements[].id`，64 字元。 |
| | `text`、`color`、`rotation` | `.raw.text`、`.raw.color`、`.raw.rotate`。顏色及角度缺值存 SQL NULL。 |
| | `removed` | false。 |

| 程度 | 診斷碼 | 條件 |
| --- | --- | --- |
| 提示 | `GROUP_UNASSIGNED_SKIPPED` | 略過未分組。 |
| 提示 | `GROUP_NAME_DEFAULTED` | 別名不是非空白字串，使用預設名稱。 |
| 提示 | `GROUP_KEY_TOO_LONG`、`GROUP_NAME_TOO_LONG` | 小組鍵超過 50 字或名稱超過 100 字。 |
| 錯誤 | `INVALID_ANNOUNCEMENT_TEXT`、`INVALID_ANNOUNCEMENT_COLOR` | 文字缺值或非字串，或有提供的顏色非字串。 |
| 錯誤 | `INVALID_ANNOUNCEMENT_ROTATION` | 有提供的角度非有限數字。 |
| 提示 | `ANNOUNCEMENT_TEXT_EMPTY`、`ANNOUNCEMENT_TEXT_TOO_LONG` | 文字為空字串或超過 500 字。 |
| 提示 | `ANNOUNCEMENT_COLOR_TOO_LONG`、`ANNOUNCEMENT_ROTATION_OUT_OF_RANGE` | 顏色超過 30 字或角度超出 −360 至 360。 |

### 座位

每班寫一列 `seating`。來源設定取 `rows.settings_entries` 裡 `key` 為 `seatingChart` 的 `raw`。整張座位表缺少時，使用建班預設列（6 列、8 欄、`teacher`、兩個空物件及一個空陣列），無提示。

| 欄位 | 來源或固定值 | 拒絕條件 |
| --- | --- | --- |
| `rows`、`cols` | `.rows`、`.cols`。 | 缺值或非 1 至 50 的整數，分別回 `INVALID_SEATING_ROWS`、`INVALID_SEATING_COLS`。 |
| `view` | `.perspective`，缺值存 `teacher`。 | 非 1 至 20 字的字串回 `INVALID_SEATING_VIEW`。 |
| `seats` | `rows.seats` 的座標對應已轉換的學生編號。 | 同一學生出現於多格回 `DUPLICATE_SEATED_STUDENT`，路徑指向重複的座標。 |
| `objects` | `.objects`，缺值存空物件。 | 有值且非物件時回 `INVALID_SEATING_OBJECTS`。 |
| `custom_objects` | 已通過轉換器驗證的 `.customObjects` 陣列，省略存空陣列。 | |

### 評語

每位學生每學期一列 `comments`，從 `rows.comments` 取值。

| 欄位 | 來源或固定值 |
| --- | --- |
| `student_id`、`semester` | 轉換列的同名欄位。學期須為兩至三位數年份加 `-1` 或 `-2`，否則回 `INVALID_COMMENT_SEMESTER`。 |
| `observation`、`comment`、`motto` | `.raw.rawComment`、`.raw.polishedComment`、`.raw.motto`。缺值或空值存空字串，其餘須為字串。 |
| `locked_comment`、`locked_motto` | 轉換列的同名布林欄位，存成 JSONB 布林。 |
| `generation_status` | `.raw.status` 為 `error` 時存 `failed`，其餘存 `idle`。匯入的評語沒有成立的產生請求，原狀態為 `generating` 時回 `COMMENT_GENERATION_RESET` 提示。 |
| `generation_error` | 原狀態為 `error` 時保留 `.raw.errorMessage` 的非空字串，其餘存 SQL NULL。 |
| `analysis`、`model` | `.raw.analysis`、`.raw.modelUsed` 的非空字串，其餘存 SQL NULL。 |
| `suggestion` | SQL NULL。`generatedAt`、`updatedAt` 保留於批次來源快照。 |

| 來源欄位 | 型別錯誤 | 超長時保留原文並提示 |
| --- | --- | --- |
| `rawComment` | `INVALID_COMMENT_OBSERVATION` | 超過 5000 字回 `COMMENT_OBSERVATION_TOO_LONG`。 |
| `polishedComment` | `INVALID_COMMENT_TEXT` | 超過 2000 字回 `COMMENT_TEXT_TOO_LONG`。 |
| `motto` | `INVALID_COMMENT_MOTTO` | 超過 200 字回 `COMMENT_MOTTO_TOO_LONG`。 |

匯入後可用 `expect: { rev: 1 }` 編輯這些列。OP-09、OP-40、OP-42、OP-44 寫入不同值時，收據列出 `prev_rev: 1` 與 `rev: 2`。OP-40 更新既有公告時接受匯入的 64 字元編號。

### 作業與繳交

| 目標表 | 欄位 | 來源或固定值 |
| --- | --- | --- |
| `tasks` | `class_id`、`task_id` | `rows.tasks[].class_id` 與 `.id`，沿用轉換的穩定編號。 |
| | `title`、`task_type` | 轉換列的同名非空字串，舊訂正仍為 `訂正`。 |
| | `published_on`、`due_on` | 轉換列的同名欄位以 `taipeiDay` 轉成臺灣日期。轉換器在缺發布或截止日時採舊日誌日期。 |
| | `semester` | 轉換列的學期，須符合臺灣發布日期歸屬的學期。 |
| | `page_text`、`voided`、`rev`、`last_op_id` | SQL NULL、false、1、SQL NULL。 |
| `submissions` | `class_id`、`task_id`、`student_id` | 轉換列的同名欄位組成複合鍵。作業及學生須在同一班。 |
| | `status`、`legacy_status_at_import` | 都取轉換列的狀態。後續操作保留 `legacy_status_at_import`。 |
| | `rev`、`basis_rev`、`assignment_active`、`last_op_id` | 1、1、true、SQL NULL。包含轉換列中 `present = false` 的待收列。 |

來源狀態容器缺席的學生維持沒有繳交列。指派名單仍未知，`UNKNOWN_ASSIGNMENT_LIST` 隨批次保存。舊訂正的關聯與指派證據見轉換產物，來源原值見批次快照。使用 `orphanTaskStatus: 'snapshot_only'` 時，已刪作業的繳交狀態留在快照，另有 `ORPHAN_TASK_STATUS` 提示。

作業預檢以 `INVALID_TASK_ID`、`INVALID_TASK_TITLE`、`INVALID_TASK_TYPE` 拒絕缺少或無效的必要文字，並以 `INVALID_TASK_PUBLISHED_ON`、`INVALID_TASK_DUE_ON`、`INVALID_TASK_SEMESTER` 拒絕非法日期與學期。繳交無法對到作業、學生，或狀態無效時，分別回 `INVALID_SUBMISSION_TASK`、`INVALID_SUBMISSION_STUDENT`、`INVALID_SUBMISSION_STATUS`。重複主鍵回 `DUPLICATE_TASK_KEY` 或 `DUPLICATE_SUBMISSION_KEY`。若轉換器已標記無法匯入，仍由既有的就緒檢查拒絕。

此版供合成驗收。啟用班的待收列可用 `expect: { rev: 1 }` 送 OP-14 改為準時，成功收據的 `prev_rev` 與 `prev_basis_rev` 都是 1。封存班回 `CLASS_ARCHIVED`。匯入列的 `last_op_id` 為空，無對應舊操作可撤銷。

## 歷史效果

`rows.legacy_effects` 每列對到一筆 `ppt.effects`。對照時先用 `submission_id` 找到轉換的繳交，再核對這筆繳交的班級、作業及學生與效果相符。每筆繳交至多一列歷史效果。

| 欄位 | 來源或固定值 |
| --- | --- |
| `class_id`、`student_id` | 轉換列的同名欄位。 |
| `effect_id`、`lineage_id` | 轉換列的 `id`，每班各自唯一。 |
| `subject_kind`、`subject_key` | `task`、轉換列的 `task_id`。 |
| `status`、`origin` | `legacy_unresolved`、`legacy`。 |
| `event`、`root_transaction_id`、`rule_id`、`rule_rev`、`created_op_id`、`reversed_op_id` | SQL NULL。 |
| `suggested_transaction_id` | 試匯時 `link_state = candidate` 取轉換列的 `transaction_id`，其餘存 SQL NULL。 |

兩種模式都讓批次的 `legacy_link_rulings` 保持 SQL NULL。模式供匯入前判斷是否拒絕候選，批次的 `import_options` 仍記錄班級設定。既有操作依 [歷史效果](../README.md#歷史效果) 處理匯入的列。啟用班可用 OP-14 改成補交並用 OP-53 裁決，封存班的兩個操作均回 `CLASS_ARCHIVED`。

## 規則與一般設定

| 目標表 | 欄位 | 來源或固定值 |
| --- | --- | --- |
| `rules` | `class_id`、`rev`、`last_op_id`、`disabled` | 同班編號、1、SQL NULL、`false`。 |
| | `rule_id`、`kind`、`event` | 來源手動規則沿用 `rows.rules[].id`，種類為 `manual`，事件為 SQL NULL。事件規則種類為 `event`，事件代號見下文。事件與預設手動規則的編號採 `ppt.class_default_id(class_id, 'rule', code)` 的算法。 |
| `rule_versions` | `class_id`、`rule_id`、`rev` | 同規則父列。 |
| | `name`、`amount`、`icon`、`category` | 手動規則取來源 `label`、`amount`、`icon`、`category`。原 `type` 留於快照。事件規則使用建班名稱和來源金額，圖示及分類為 SQL NULL。金額保留正負號。 |
| | `effective_at` | 切換日的臺灣時間零時。 |
| `settings_entries` | `class_id`、`rev`、`last_op_id` | 同班編號、1、SQL NULL。 |
| | `key`、`value` | `taskTypes`、`ruleCategories`、`semesterPeriods` 保存來源原值，期間物件保留所有來源鍵。 `shopMeta` 只取來源 `shop` 的名稱及圖示。 `currentSemester` 取轉換結果，來源缺省時由轉換器依切換日推算。 |
| | `key = currency` 的 `value` | 現行 `currency` 原值優先；缺少時，舊 `currencyRates` 的 `fish`、`cookie` 分別依舊畫面的十進位 `parseInt` 對到 `tier1.rate`、`tier2.rate`。缺少的費率和其餘幣別欄位用建班值，提供的費率須能得到 1 至 100000 的整數。 |

建班預設逐鍵補入缺少的 `currency`、`ruleCategories`、`shopMeta`、`taskTypes`，明示空清單原樣寫入。 `automation.latePenalty`、`missingPenalty`、`dailyQuestBonus` 依序對到 `submission.late`、`submission.missing`、`daily_quest.complete`。每個事件金額缺省時各自用建班值，明示 0 原樣寫入。只有整組 `behaviorRules` 缺席才補三條預設手動規則；空清單表示該班沒有手動規則。預設內容依建班預設函式，匯入直接寫表。

來源設定須符合新版格式，無效項目退回整班。 `dutyJobId` 隨值日寫入。`agentLimits`、`correctionOverdueGraceDays` 由新版功能管理。舊點數交易與歷史效果的規則欄位留空。匯入完成後，啟用班可用 OP-38 和 OP-39 改版、停用手動規則，或用 OP-14 依事件規則處理遲交。

## 商品與背包

| 資料表 | 欄位 | 對照 |
| --- | --- | --- |
| `products` | `class_id`、`product_id` | 同班編號及轉換後的商品 `id`。建班預設商品編號採 `ppt.class_default_id(class_id, 'product', code)` 的算法。 |
| | `name`、`icon`、`description`、`price` | 來源同名欄位，圖示與說明缺省時存 SQL NULL。價格是非負有限數。 |
| | `price_unit`、`stock`、`initial_stock` | 來源 `priceUnit`、`stock`、`initialStock`。缺單位按 `point`，有效單位為 `point`、`fish`、`cookie`。兩種庫存接受 PostgreSQL `integer` 範圍內的非負整數，空值存 SQL NULL。 |
| | `disabled`、`rev`、`last_op_id` | `false`、1、SQL NULL。 |
| `inventory_items` | `class_id`、`item_id`、`student_id`、`product_id` | 同班編號、轉換後物品的 `id` 及同班學生、商品的對照編號，每件一列。 |
| | `product_name`、`product_icon` | 來源購買快照。依舊護照顯示，品名缺省用空字串，圖示缺省或空字串時顯示 🎁。 |
| | `purchase_transaction_id`、`status`、`rev`、`last_op_id` | SQL NULL、`held`、1、SQL NULL。匯入物品保留來源庫存及點數。 |

來源有 `shop` 時只採 `shop.products`，空清單照空。兩代清單都缺席才補六項建班預設，單位 `cookie` 且庫存等於初始庫存。只有 `storeItems`，或背包指到未選用清單時，拒絕整班並回報上表對應代碼。兩代清單如觸發轉換器的重複編號或不明參照錯誤，沿用原有的就緒檢查。

## 職務、值日與值日職務設定

| 資料表 | 欄位 | 對照 |
| --- | --- | --- |
| `jobs` | `class_id`、`job_id` | 班級編號及轉換器產生的職務編號。 |
| | `title`、`salary`、`icon`、`cycle`、`category` | 來源同名欄位。職稱須為 1 至 100 字，薪資須為 0 至 100000 整數。週期接受 `daily`、`weekly`、`monthly`、`semester`、`once`。圖示或分類缺欄時存 SQL NULL。 |
| | `assignee_ids` | 依職務聚合，同班學生編號按來源順序存為陣列，無指派存空陣列。 |
| | `disabled`、`origin`、`rev`、`last_op_id` | `false`、`migration`、1、SQL NULL。補出的建班職務使用 `origin = op`。 |
| `daily_duties` | `class_id`、`duty_date`、`student_ids` | 班級編號、存檔的有效日及同班學生對照編號，名單保留來源順序。 |
| | `rev`、`last_op_id` | 1、SQL NULL。 |
| `settings_entries` | `class_id`、`key`、`value`、`rev`、`last_op_id` | 同班、`dutyJobId`、對照後的同班職務編號（JSON 字串）或明示的 JSON null、1、SQL NULL。來源缺鍵時維持零列，來源職務懸空時沿用轉換器的 `ORPHAN_JOB` 拒絕整班。 |

只有整組 `jobs` 缺席時補班長、衛生長、路隊長三個每週職務，編號比照 `ppt.class_default_id(class_id, 'job', code)`。明示空清單保留零列。

值日最多一列。日期須為有效的 `YYYY-MM-DD`，保留存檔日期。個別缺少 `studentIds` 或 `paid` 時以空陣列及 `false` 解讀。有效日期即使名單為空也寫當日列。整組缺席，或日期空、名單空且未付時，值日表維持零列。有名單或已付而缺少有效日期時拒絕整班。

匯入保留帳本既有薪資交易及批次快照裡的原始 `paid`，無新增薪資或薪資效果。OP-28 預設以來源註記略過匯入的一次性職務，其餘週期依期別首日判斷，值日職務交由 OP-30。OP-30 預設略過切換日前的日期，老師明示 `include_legacy_periods` 時沿用既有流程。

切換日的名單照存，啟用班可以用 OP-30 發當日薪資，重送依新版薪資效果攔重。舊薪資交易與 `paid: false` 均無法判定該日是否已發。試匯前若遇到切換日當天或其後標示 `paid: true` 的來源，先核對舊帳。舊班封存時 OP-30 會被拒絕，日後解封且要發切換日薪資前，須先核對舊帳。

## 匯入後核對

`verifyImportedClass(client, converted, options)` 重建匯入計畫並以同一個唯讀查詢核對二十張匯入表，批次的 `imported_at` 除外。交易的 `occurred_at`、`effective_at` 與規則版本的 `effective_at` 轉成 PostgreSQL 的 `timestamptz` 比對瞬間，其餘欄位以 JSONB 比對。規則以 `class_id`、`rule_id` 核對，規則版本的主鍵另含 `rev`，設定以 `class_id`、`key` 核對。作業、繳交、效果、商品及背包依完整主鍵核對。效果使用 `class_id`、`effect_id`，作業日期以臺灣日期字串比較。商品使用 `class_id`、`product_id`，價格是 JSONB 數值比較。背包使用 `class_id`、`item_id`。職務使用 `class_id`、`job_id`，薪資比較數值。值日使用 `class_id`、`duty_date`，日期比較 `YYYY-MM-DD`，兩表的名單比較陣列順序。計畫遭拒會直接回 `{ ok: false, reason: 'PLAN_REJECTED' }`。

其他結果回 `{ ok, checked, mismatches }`。`checked` 以表名為鍵，計算雙方都有且進行欄位比對的列，包含零筆。差異項目為 `{ table, key, field, kind }`，`key` 是定位該列的鍵值物件。`kind` 為 `missing`（少列）、`extra`（多列）或 `different`（欄位不同），少列或多列時 `field` 為 `null`。

核對不一致時，程式只回報差異。已提交的匯入需要退回時，處理方式見 [交易與退回](#交易與退回)。

命令列成功或拒絕時的診斷只列計數、固定表欄名稱及遮罩後的錯誤路徑。摘要包含規則、規則版本及設定的實寫和核對計數，省略規則名稱與設定內容。學生姓名、交易理由、舊交易編號、作業標題、學生舊鍵、快照及提示原值均保留於來源或匯入資料，摘要省略這些值。職務欄值、值日名單、指派路徑中的職務舊鍵及核對差異的列識別碼也會遮罩。

## 命令列入口

```sh
node server/db-v2/import/cli.js '<來源檔>' --database '<資料庫名稱>' \
  --teacher-id '<老師編號>' --class-status '<active 或 archived>' \
  --decisions '<JSON>' [--mode '<trial 或 formal>']
```

來源檔是轉換器接受的 JSON。可加 `--school-year '<學年>'` 或 `--alias '<別名>'`。以環境變數 `PPT_IMPORT_ADMIN_URL_FILE` 指向單行管理連線字串檔。程式把連線的資料庫改為 `--database` 指定的值，空值和保留庫名 `postgres`、`template0`、`template1` 會先遭拒。連線後依序核對 `current_database()`、執行 `SET ROLE ppt_owner` 並核對 `current_user`、確認 `ppt.migration_batches` 存在。檢查不通過時不匯入。

在測試環境的一次性容器執行時，使用含本版程式與 `pg` 正式相依的映像，讓容器使用者可讀掛入的來源 JSON 和管理連線字串檔，並設定 `PPT_IMPORT_ADMIN_URL_FILE`。現有映像的工作目錄是 `/app/server`，入口路徑用 `db-v2/import/cli.js`。目標庫須先安裝新版資料表，管理連線須可切換為 `ppt_owner`。

| 結束碼 | 條件 |
| --- | --- |
| 0 | 已匯入或同版同批重送，且核對一致。 |
| 1 | 匯入遭拒或核對不一致。 |
| 2 | 參數、來源讀取、連線、目標庫檢查失敗或執行例外。 |

結束碼 0 或 1 時標準輸出只印一份白名單 JSON。例外及檢查失敗用標準錯誤輸出固定英文代碼，資料庫例外可附 SQLSTATE。

| 摘要欄位 | 內容 |
| --- | --- |
| `database`、`status`、`class_id`、`batch_id` | 指定目標庫、匯入狀態及轉換後的班級和批次編號。 |
| `mode` | 本次使用的模式，`trial` 或 `formal`。 |
| `converter_version`、`importer_version` | 本次使用的轉換和匯入版本。 |
| `converter_row_counts`、`counts` | 轉換器的白名單表計數及本次實寫筆數。來源白名單含手動規則 `rules`、設定列 `settings_entries`、商品 `products`、背包 `inventory_items`，歷史效果用 `effects` 為鍵。規則版本由匯入器建立，列在實寫與核對計數。商品的來源計數涵蓋轉換器取得的兩代清單，實寫計數依選用清單或建班預設計算。來源白名單也含 `jobs`、`job_assignments`、`daily_duties`，指派聚合進職務，值日職務設定併入 `settings_entries`。來源缺職務時來源計數為 0，實寫為 3。 |
| `error_counts`、`error_paths`、`notice_counts` | 依代碼計數，錯誤路徑最多 50 筆。陣列序號及固定名稱原樣保留，來源自訂鍵與其餘名稱遮罩為 `*`。 |
| `duplicate_seat_numbers`、`legacy_seat_only_count`、`seating_source` | 重複座號的整數及學生路徑、只有舊 `seatNumber` 的學生數、座位來源 `source` 或 `default`。 |
| `verification` | `ok`、`checked`、`mismatch_count`、最多 50 筆只包含 `table`、`field` 及 `kind` 的 `mismatches`。匯入遭拒時為 `null`。 |
