const PDFJS_VERSION = "4.10.38";
const TESSERACT_VERSION = "6.0.1";
const PDFJS_BASE = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build`;
const TESSERACT_BASE = `https://cdn.jsdelivr.net/npm/tesseract.js@${TESSERACT_VERSION}/dist`;

export const MAX_STUDY_FILES = 5;
export const MAX_PDF_BYTES = 15 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 25 * 1024 * 1024;
export const MAX_PDF_PAGES = 20;
export const MAX_EXTRACTED_CHARACTERS = 50000;

function isPdf(file) {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
}

function isImage(file) {
  return /^image\/(jpeg|png|webp)$/i.test(file.type || "") || /\.(jpe?g|png|webp)$/i.test(file.name || "");
}

export function validateStudyFiles(input) {
  const files = Array.from(input || []);
  if (!files.length) return { files: [], error: "Choose at least one PDF or image." };
  if (files.length > MAX_STUDY_FILES) return { files: [], error: `Choose no more than ${MAX_STUDY_FILES} files at a time.` };

  let totalBytes = 0;
  for (const file of files) {
    const pdf = isPdf(file);
    const image = isImage(file);
    if (!pdf && !image) {
      return { files: [], error: `“${file.name || "This file"}” is not supported. Use PDF, JPG, PNG or WebP.` };
    }
    const limit = pdf ? MAX_PDF_BYTES : MAX_IMAGE_BYTES;
    if (!Number.isFinite(file.size) || file.size <= 0 || file.size > limit) {
      return { files: [], error: `${file.name || "A file"} is empty or too large. PDFs must be 15 MB or less; images 8 MB or less.` };
    }
    totalBytes += file.size;
  }
  if (totalBytes > MAX_TOTAL_BYTES) {
    return { files: [], error: "The selected files are larger than 25 MB in total. Choose fewer or smaller files." };
  }
  return { files, error: null };
}

let pdfjsPromise;
async function getPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(`${PDFJS_BASE}/pdf.min.mjs`).then(pdfjs => {
      pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS_BASE}/pdf.worker.min.mjs`;
      return pdfjs;
    }).catch(error => {
      pdfjsPromise = null;
      throw new Error(`PDF reader could not load. Check your internet connection and try again. (${error.message})`);
    });
  }
  return pdfjsPromise;
}

async function createOcrWorker(onProgress) {
  const Tesseract = await import(`${TESSERACT_BASE}/tesseract.esm.min.js`);
  return Tesseract.createWorker("eng", 1, {
    workerPath: `${TESSERACT_BASE}/worker.min.js`,
    corePath: "https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0",
    langPath: "https://tessdata.projectnaptha.com/4.0.0",
    logger: message => {
      if (message.status) onProgress?.({ stage: message.status, progress: message.progress || 0 });
    }
  });
}

async function renderPdfPage(page) {
  const baseViewport = page.getViewport({ scale: 1 });
  const scale = Math.min(2, 1600 / Math.max(baseViewport.width, baseViewport.height));
  const viewport = page.getViewport({ scale: Math.max(1, scale) });
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Your browser could not prepare a page for text recognition.");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvasContext: context, viewport }).promise;
  return canvas;
}

async function extractPdf(file, onProgress, getWorker) {
  const pdfjs = await getPdfJs();
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  try {
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new Error(`${file.name} has ${pdf.numPages} pages. The free flashcard tool currently supports up to ${MAX_PDF_PAGES} pages per PDF.`);
    }
    const parts = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      onProgress?.({ stage: `Reading ${file.name}: page ${pageNumber} of ${pdf.numPages}`, progress: pageNumber / pdf.numPages });
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      let pageText = content.items.map(item => item.str || "").join(" ").replace(/\s+/g, " ").trim();

      // Scanned PDFs have no selectable text. Render only those pages for local OCR.
      if (pageText.length < 40) {
        const canvas = await renderPdfPage(page);
        const worker = await getWorker();
        const recognised = await worker.recognize(canvas);
        pageText = recognised.data.text || "";
        canvas.width = 1;
        canvas.height = 1;
      }
      if (pageText) parts.push(`[Page ${pageNumber}]\n${pageText}`);
      page.cleanup();
      if (parts.join("\n\n").length > MAX_EXTRACTED_CHARACTERS) break;
    }
    return parts.join("\n\n");
  } finally {
    await pdf.destroy();
  }
}

async function extractImage(file, getWorker) {
  const worker = await getWorker();
  const result = await worker.recognize(file);
  return result.data.text || "";
}

export async function extractStudyFiles(input, onProgress = () => {}) {
  const validation = validateStudyFiles(input);
  if (validation.error) throw new Error(validation.error);

  let worker = null;
  const getWorker = async () => {
    if (!worker) worker = await createOcrWorker(onProgress);
    return worker;
  };

  const sections = [];
  try {
    for (let index = 0; index < validation.files.length; index += 1) {
      const file = validation.files[index];
      onProgress({ stage: `Preparing ${file.name} (${index + 1} of ${validation.files.length})`, progress: index / validation.files.length });
      const text = file.type === "application/pdf" || /\.pdf$/i.test(file.name || "")
        ? await extractPdf(file, onProgress, getWorker)
        : await extractImage(file, getWorker);
      if (text.trim()) sections.push(`SOURCE: ${file.name}\n\n${text.trim()}`);
    }
    const combined = sections.join("\n\n--------------------\n\n").slice(0, MAX_EXTRACTED_CHARACTERS);
    if (combined.trim().length < 40) {
      throw new Error("We couldn't read enough text. Try a clearer photo, a sharper scan, or a PDF with selectable text.");
    }
    return combined;
  } finally {
    if (worker) await worker.terminate();
  }
}
