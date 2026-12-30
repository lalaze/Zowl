import { useState, type DragEvent } from "react";

export const MAX_SCREENSHOT_FILE_BYTES = 8 * 1024 * 1024;
export const SCREENSHOT_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
export const SCREENSHOT_ACCEPT =
  ".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp";

export function useFileDrop(onDrop: (files: FileList) => void) {
  const [dragging, setDragging] = useState(false);
  const dropHandlers = {
    onDragEnter(event: DragEvent) {
      event.preventDefault();
      setDragging(true);
    },
    onDragOver(event: DragEvent) {
      event.preventDefault();
    },
    onDragLeave(event: DragEvent) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        setDragging(false);
      }
    },
    onDrop(event: DragEvent) {
      event.preventDefault();
      setDragging(false);
      onDrop(event.dataTransfer.files);
    },
  };
  return { dragging, dropHandlers };
}
