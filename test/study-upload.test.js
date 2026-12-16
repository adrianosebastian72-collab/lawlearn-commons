import test from "node:test";
import assert from "node:assert/strict";
import { validateStudyFiles, MAX_STUDY_FILES, MAX_PDF_BYTES, MAX_IMAGE_BYTES } from "../public/study-upload.js";

const file = (name, type, size) => ({ name, type, size });

test("accepts PDFs and common image formats for local flashcard extraction", () => {
  const result = validateStudyFiles([
    file("lecture.pdf", "application/pdf", 1000),
    file("notes.jpg", "image/jpeg", 1000),
    file("board.png", "image/png", 1000),
    file("diagram.webp", "image/webp", 1000)
  ]);
  assert.equal(result.error, null);
  assert.equal(result.files.length, 4);
});

test("rejects unsupported file types", () => {
  const result = validateStudyFiles([file("program.exe", "application/octet-stream", 1000)]);
  assert.match(result.error, /not supported/);
});

test("rejects files larger than their individual limits", () => {
  assert.match(validateStudyFiles([file("large.pdf", "application/pdf", MAX_PDF_BYTES + 1)]).error, /too large/);
  assert.match(validateStudyFiles([file("large.png", "image/png", MAX_IMAGE_BYTES + 1)]).error, /too large/);
});

test("limits the number of files selected at once", () => {
  const files = Array.from({ length: MAX_STUDY_FILES + 1 }, (_, index) => file("note-" + index + ".png", "image/png", 100));
  assert.match(validateStudyFiles(files).error, /no more than/);
});
