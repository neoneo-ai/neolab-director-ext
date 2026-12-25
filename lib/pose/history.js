/**
 * 撤销 / 重做栈：保存姿态快照字符串。
 */
export const REDO_MAX = 50;

export function createHistory(capture) {
  const undoStack = [];
  const redoStack = [];

  function pushUndo() {
    undoStack.push(capture());
    if (undoStack.length > REDO_MAX) undoStack.shift();
    redoStack.length = 0;
  }

  function undo(apply) {
    if (!undoStack.length) return false;
    redoStack.push(capture());
    apply(JSON.parse(undoStack.pop()));
    return true;
  }

  function redo(apply) {
    if (!redoStack.length) return false;
    undoStack.push(capture());
    apply(JSON.parse(redoStack.pop()));
    return true;
  }

  return { pushUndo, undo, redo, undoStack, redoStack };
}
