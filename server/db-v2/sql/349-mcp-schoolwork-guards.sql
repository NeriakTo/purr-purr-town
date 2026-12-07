-- 移除小野作業與訂正的兩支分支檢查函式。
DROP FUNCTION IF EXISTS ppt.check_mcp_schoolwork_branch(jsonb, jsonb);
DROP FUNCTION IF EXISTS ppt.correction_has_undoable_basis(ppt.corrections);
