import html2canvas from 'html2canvas';
import jsPDF from 'jspdf';
import { FichaTCC } from '../types';
import { OFFICIAL_FAATESP_LOGO, getSignatureForProfessor } from './signatures';
import { storageService } from '../services/storage';
import { getFichaExportFilename } from './filenameHelper';

/**
 * Sanitizes all loaded document.styleSheets by replacing 'oklch(...)' or modern colors.
 * This prevents html2canvas's internal parser from throwing "unsupported color function".
 */
function sanitizeStyleSheets(): void {
  try {
    const sheets = Array.from(document.styleSheets);
    for (const sheet of sheets) {
      try {
        const rules = sheet.cssRules || sheet.rules;
        if (!rules) continue;
        for (let i = rules.length - 1; i >= 0; i--) {
          const rule = rules[i];
          if (rule.cssText && (rule.cssText.includes('oklch') || rule.cssText.includes('color-mix') || rule.cssText.includes('light-dark'))) {
            try {
              const cleanText = rule.cssText
                .replace(/oklch\([^)]+\)/gi, '#1e293b')
                .replace(/color-mix\([^)]+\)/gi, '#1e293b')
                .replace(/light-dark\([^)]+\)/gi, '#1e293b');
              sheet.deleteRule(i);
              sheet.insertRule(cleanText, i);
            } catch {
              // Ignore single rule replace error
            }
          }
        }
      } catch {
        // Ignore cross-origin stylesheet access restrictions
      }
    }
  } catch {
    // Ignore overall stylesheet access errors
  }
}

/**
 * Renders an element to HTMLCanvasElement safely.
 */
async function renderElementToCanvas(element: HTMLElement): Promise<HTMLCanvasElement> {
  sanitizeStyleSheets();

  return await html2canvas(element, {
    scale: 2,
    useCORS: true,
    allowTaint: true,
    logging: false,
    backgroundColor: '#ffffff',
    scrollX: 0,
    scrollY: 0,
    onclone: (clonedDoc: Document) => {
      // 1. Clean style elements
      clonedDoc.querySelectorAll('style').forEach((styleEl) => {
        if (styleEl.textContent && (styleEl.textContent.includes('oklch') || styleEl.textContent.includes('color-mix'))) {
          styleEl.textContent = styleEl.textContent
            .replace(/oklch\([^)]+\)/gi, '#1e293b')
            .replace(/color-mix\([^)]+\)/gi, '#1e293b');
        }
      });
      // 2. Clean inline styles
      clonedDoc.querySelectorAll('*').forEach((el) => {
        const htmlEl = el as HTMLElement;
        if (htmlEl.style && htmlEl.style.cssText && (htmlEl.style.cssText.includes('oklch') || htmlEl.style.cssText.includes('color-mix'))) {
          htmlEl.style.cssText = htmlEl.style.cssText
            .replace(/oklch\([^)]+\)/gi, '#1e293b')
            .replace(/color-mix\([^)]+\)/gi, '#1e293b');
        }
      });
    }
  });
}

function findTargetElement(elementId?: string): HTMLElement {
  if (elementId) {
    const el = document.getElementById(elementId);
    if (el) return el;
  }
  const primary = document.getElementById('ficha-preview-container');
  if (primary) return primary;
  const global = document.getElementById('global-export-preview-canvas');
  if (global) return global;
  const dashboard = document.getElementById('dashboard-export-target-preview');
  if (dashboard) return dashboard;
  const secondary = document.getElementById('export-preview-canvas');
  if (secondary) return secondary;
  const byClass = document.querySelector('.print-container') as HTMLElement;
  if (byClass) return byClass;
  throw new Error('Elemento visual da Ficha TCC não encontrado na página.');
}

/**
 * Generates a complete, multi-page A4 PDF document natively with jsPDF.
 * Renders 100% of all ficha fields with automatic pagination and ZERO text truncation.
 * Includes the OFFICIAL FAATESP LOGO and the OFFICIAL SIGNATURE IMAGE.
 */
export function buildNativeJsPdfBlob(ficha: FichaTCC): Blob {
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = 210;
  const pageHeight = 297;
  const marginX = 13.5;
  const contentWidth = pageWidth - (marginX * 2); // 183 mm
  const maxContentY = pageHeight - 23; // 274 mm (reserves clean space for footer)

  let currentY = 9;

  /**
   * Normalizes and sanitizes any text pasted from Word/Google Docs/ABNT/Web
   * into 100% WinAnsi (ISO-8859-1) safe characters for jsPDF's built-in Helvetica font.
   * Prevents jsPDF from switching to broken UTF-16 spacing or miscalculating text width.
   */
  const sanitizePdfText = (input: string): string => {
    if (!input) return '';
    return input
      .normalize('NFC')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u000B\u000C\u2028\u2029]/g, '\n')
      .replace(/[\u201C\u201D\u201E\u00AB\u00BB]/g, '"')
      .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
      .replace(/[\u2013\u2014\u2015\u2212]/g, '-')
      .replace(/\u2026/g, '...')
      .replace(/[\u2022\u25AA\u25AB\u25CF\u25CB\u2023\u2043]/g, '- ')
      .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
      .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
      .replace(/\t/g, '  ')
      // Replace any remaining character outside Latin-1 printable range (keeping \n)
      .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, '');
  };

  /**
   * Splits a single line that still exceeds maxWidth (e.g., long URLs, DOIs, or unbroken tokens)
   * strictly within maxWidth, preferring clean break characters like '/', '?', '&', '-', '_', '.'.
   */
  const hardBreakOversizedLine = (line: string, maxWidth: number): string[] => {
    if (!line || pdf.getTextWidth(line) <= maxWidth) {
      return [line];
    }

    const result: string[] = [];
    let remaining = line;

    while (remaining.length > 0) {
      if (pdf.getTextWidth(remaining) <= maxWidth) {
        result.push(remaining);
        break;
      }

      // Binary search for the maximum number of characters that strictly fit in maxWidth
      let low = 1;
      let high = remaining.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (pdf.getTextWidth(remaining.slice(0, mid)) <= maxWidth) {
          low = mid;
        } else {
          high = mid - 1;
        }
      }

      let cutIdx = Math.max(1, low);

      // Prefer breaking after a space or natural URL/punctuation delimiter if reasonably close
      const candidate = remaining.slice(0, cutIdx);
      const minPreferredIdx = Math.floor(cutIdx * 0.45);
      let bestBreak = -1;
      for (let i = candidate.length - 1; i >= minPreferredIdx; i--) {
        const ch = candidate[i];
        if (ch === ' ' || ch === '/' || ch === '-' || ch === '?' || ch === '&' || ch === '=' || ch === '_' || ch === '.' || ch === ';' || ch === ',') {
          bestBreak = ch === ' ' ? i : i + 1;
          break;
        }
      }

      if (bestBreak > 0 && bestBreak <= cutIdx) {
        cutIdx = bestBreak;
      }

      const piece = remaining.slice(0, cutIdx).trimEnd();
      if (piece.length > 0) {
        result.push(piece);
      }
      remaining = remaining.slice(cutIdx).trimStart();
    }

    return result.length > 0 ? result : [''];
  };

  /**
   * Wraps text preserving explicit paragraph breaks and guaranteeing that EVERY line
   * fits strictly inside maxWidth (including long URLs and DOIs with zero spaces).
   * Must be called AFTER setting the exact font family, style, and fontSize that will draw the text.
   */
  const wrapPreservingParagraphs = (rawText: string, maxWidth: number, emptyFallback: string): string[] => {
    const cleaned = sanitizePdfText(rawText || '').trim();
    const safeWidth = Math.max(10, maxWidth - 0.5);

    const wrapSingleBlock = (text: string): string[] => {
      const initialLines: string[] = pdf.splitTextToSize(text, safeWidth);
      const strictLines: string[] = [];
      for (const ln of initialLines) {
        if (pdf.getTextWidth(ln) <= safeWidth) {
          strictLines.push(ln);
        } else {
          strictLines.push(...hardBreakOversizedLine(ln, safeWidth));
        }
      }
      return strictLines;
    };

    if (!cleaned) {
      return wrapSingleBlock(sanitizePdfText(emptyFallback));
    }

    const paragraphs = cleaned.split('\n');
    const allLines: string[] = [];

    paragraphs.forEach((para, idx) => {
      const trimmed = para.trim();
      if (!trimmed) {
        if (allLines.length > 0 && allLines[allLines.length - 1] !== '') {
          allLines.push('');
        }
        return;
      }
      allLines.push(...wrapSingleBlock(trimmed));
      if (idx < paragraphs.length - 1) {
        const nextNonEmpty = paragraphs.slice(idx + 1).some((p) => p.trim().length > 0);
        if (nextNonEmpty && paragraphs[idx + 1].trim().length > 0) {
          allLines.push('');
        }
      }
    });

    return allLines.length > 0 ? allLines : wrapSingleBlock(sanitizePdfText(emptyFallback));
  };

  const addNewPage = () => {
    pdf.addPage();
    // Subtle continuation header so multi-page documents stay official and easy to read
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(7.5);
    pdf.setTextColor(71, 85, 105);
    pdf.text('FAATESP - FICHA DE ACOMPANHAMENTO DE TCC (CONTINUAÇÃO)', marginX, 13);
    pdf.setFont('helvetica', 'normal');
    const alunoHeader = sanitizePdfText(ficha.nomeAluno || 'Aluno(a)').slice(0, 48);
    pdf.text(alunoHeader, pageWidth - marginX, 13, { align: 'right' });
    pdf.setDrawColor(203, 213, 225);
    pdf.setLineWidth(0.3);
    pdf.line(marginX, 15.5, pageWidth - marginX, 15.5);
    currentY = 20;
  };

  const ensureSpace = (neededHeight: number) => {
    if (currentY + neededHeight > maxContentY) {
      addNewPage();
    }
  };

  // 1. Header with Official FAATESP Logo Image (Centered)
  try {
    const logoData = storageService.getInstitutionalLogo() || ficha.logoUrl || OFFICIAL_FAATESP_LOGO;
    pdf.addImage(logoData, 'PNG', 45, 9, 120, 20);
  } catch {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(14);
    pdf.setTextColor(0, 51, 102);
    pdf.text('FAATESP - FACULDADE ÁLVARES DE AZEVEDO', 105, 20, { align: 'center' });
  }

  // 2. Official Header Banner "FICHA DE ACOMPANHAMENTO DE TCC"
  currentY = 32;
  pdf.setFillColor(255, 255, 255);
  pdf.setDrawColor(15, 23, 42);
  pdf.setLineWidth(0.4);
  pdf.rect(marginX, currentY, contentWidth, 7.5, 'FD');
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(10.5);
  pdf.setTextColor(15, 23, 42);
  pdf.text('FICHA DE ACOMPANHAMENTO DE TCC', 105, currentY + 5.2, { align: 'center' });

  currentY += 10;

  // 3. Academic Identification Table (3 Dynamic Rows, ZERO truncation, strict width fit)
  const col1Width = contentWidth * 0.72; // ~131.76 mm
  const col2Width = contentWidth * 0.28; // ~51.24 mm
  const col2X = marginX + col1Width;

  pdf.setDrawColor(148, 163, 184);
  pdf.setLineWidth(0.3);

  // Row 1: Nome do Aluno & Semestre / Ano
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  const alunoLines = wrapPreservingParagraphs(ficha.nomeAluno || '', col1Width - 4.5, 'Não informado');
  const semLines = wrapPreservingParagraphs(ficha.semestre || '', col2Width - 4.5, '7º Semestre 2026/2');
  const row1H = Math.max(10.5, Math.max(alunoLines.length, semLines.length) * 3.8 + 6.5);

  pdf.setFillColor(255, 255, 255);
  pdf.rect(marginX, currentY, col1Width, row1H, 'FD');
  pdf.rect(col2X, currentY, col2Width, row1H, 'FD');

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7);
  pdf.setTextColor(100, 116, 139);
  pdf.text('NOME DO ALUNO(A):', marginX + 2.2, currentY + 3.5);
  pdf.setFontSize(8.5);
  pdf.setTextColor(15, 23, 42);
  alunoLines.forEach((ln, idx) => {
    pdf.text(ln, marginX + 2.2, currentY + 7.5 + (idx * 3.8));
  });

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7);
  pdf.setTextColor(100, 116, 139);
  pdf.text('SEMESTRE / ANO:', col2X + 2.2, currentY + 3.5);
  pdf.setFontSize(8.5);
  pdf.setTextColor(15, 23, 42);
  semLines.forEach((ln, idx) => {
    pdf.text(ln, col2X + 2.2, currentY + 7.5 + (idx * 3.8));
  });

  currentY += row1H;

  // Row 2: Curso & Professor Orientador
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8);
  const cursoLines = wrapPreservingParagraphs(ficha.curso || '', col1Width - 4.5, 'Não informado');
  const profLines = wrapPreservingParagraphs(ficha.professorOrientador || '', col2Width - 4.5, 'Profa. Marinês Borba');
  const row2H = Math.max(10.5, Math.max(cursoLines.length, profLines.length) * 3.6 + 6.5);

  pdf.setFillColor(255, 255, 255);
  pdf.rect(marginX, currentY, col1Width, row2H, 'FD');
  pdf.rect(col2X, currentY, col2Width, row2H, 'FD');

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7);
  pdf.setTextColor(100, 116, 139);
  pdf.text('CURSO:', marginX + 2.2, currentY + 3.5);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8);
  pdf.setTextColor(15, 23, 42);
  cursoLines.forEach((ln, idx) => {
    pdf.text(ln, marginX + 2.2, currentY + 7.5 + (idx * 3.6));
  });

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7);
  pdf.setTextColor(100, 116, 139);
  pdf.text('PROFESSOR(A) ORIENTADOR(A):', col2X + 2.2, currentY + 3.5);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8);
  pdf.setTextColor(15, 23, 42);
  profLines.forEach((ln, idx) => {
    pdf.text(ln, col2X + 2.2, currentY + 7.5 + (idx * 3.6));
  });

  currentY += row2H;

  // Row 3: Título do Trabalho (FULL, dynamic height) & Nota Final
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  const splitTitle = wrapPreservingParagraphs(ficha.tituloTrabalho || '', col1Width - 4.5, 'Título não preenchido');
  const row3H = Math.max(12.5, (splitTitle.length * 3.9) + 6.8);

  pdf.setFillColor(255, 255, 255);
  pdf.rect(marginX, currentY, col1Width, row3H, 'FD');
  pdf.rect(col2X, currentY, col2Width, row3H, 'FD');

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7);
  pdf.setTextColor(100, 116, 139);
  pdf.text('TÍTULO DO TRABALHO DE CONCLUSÃO DE CURSO (TCC):', marginX + 2.2, currentY + 3.5);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  pdf.setTextColor(15, 23, 42);
  splitTitle.forEach((ln, idx) => {
    pdf.text(ln, marginX + 2.2, currentY + 7.8 + (idx * 3.9));
  });

  const notaCenterY = currentY + (row3H / 2);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7);
  pdf.setTextColor(100, 116, 139);
  pdf.text('NOTA FINAL:', col2X + (col2Width / 2), notaCenterY - 1.5, { align: 'center' });
  pdf.setFontSize(11);
  pdf.setTextColor(15, 23, 42);
  const notaLabel = ficha.nota ? `${sanitizePdfText(String(ficha.nota))} / 10` : '___ / 10';
  pdf.text(notaLabel, col2X + (col2Width / 2), notaCenterY + 3.8, { align: 'center' });

  currentY += row3H + 4;

  // Helper to render any section completely across 1 or multiple pages with ZERO truncation and ZERO overflow
  const renderFullSection = (
    title: string,
    content: string,
    emptyFallback = 'Nenhum conteúdo informado.',
    isItalic = false
  ) => {
    const headerH = 5.6;
    const padTop = 4.6;
    const padBottom = 3.6;
    const lineH = 4.1;
    const innerPadX = 3.2;
    const innerMaxWidth = contentWidth - (innerPadX * 2);

    pdf.setFont('helvetica', isItalic ? 'italic' : 'normal');
    pdf.setFontSize(8.5);
    const allLines = wrapPreservingParagraphs(content, innerMaxWidth, emptyFallback);

    let lineIdx = 0;
    let isContinuation = false;

    while (lineIdx < allLines.length) {
      // Skip leading blank spacer lines at the very start of a continuation box
      while (isContinuation && lineIdx < allLines.length && allLines[lineIdx] === '') {
        lineIdx++;
      }
      if (lineIdx >= allLines.length) {
        currentY += 3;
        break;
      }

      // Ensure room for section header + at least 2 lines of text
      ensureSpace(headerH + padTop + padBottom + (lineH * 2));

      // Draw section header bar
      pdf.setFillColor(255, 255, 255);
      pdf.setDrawColor(15, 23, 42);
      pdf.setLineWidth(0.35);
      pdf.rect(marginX, currentY, contentWidth, headerH, 'FD');
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(8);
      pdf.setTextColor(15, 23, 42);
      pdf.text(isContinuation ? `${title} (CONTINUAÇÃO)` : title, marginX + 2.5, currentY + 3.9);
      currentY += headerH;

      const availableForBox = maxContentY - currentY;
      const maxLinesThisPage = Math.max(1, Math.floor((availableForBox - padTop - padBottom) / lineH) + 1);
      const chunk = allLines.slice(lineIdx, lineIdx + maxLinesThisPage);

      // Trim trailing blank line at the bottom of a split page for cleaner framing
      let renderChunk = chunk;
      if (lineIdx + chunk.length < allLines.length) {
        while (renderChunk.length > 1 && renderChunk[renderChunk.length - 1] === '') {
          renderChunk = renderChunk.slice(0, -1);
        }
      }

      const rawBoxHeight = padTop + ((renderChunk.length - 1) * lineH) + padBottom;
      const boxHeight = Math.min(availableForBox, Math.max(12, rawBoxHeight));

      // Draw content box
      pdf.setFillColor(255, 255, 255);
      pdf.setDrawColor(148, 163, 184);
      pdf.setLineWidth(0.3);
      pdf.rect(marginX, currentY, contentWidth, boxHeight, 'FD');

      pdf.setFont('helvetica', isItalic ? 'italic' : 'normal');
      pdf.setFontSize(8.5);
      pdf.setTextColor(15, 23, 42);

      let textY = currentY + padTop;
      renderChunk.forEach((line) => {
        if (line !== '') {
          pdf.text(line, marginX + innerPadX, textY);
        }
        textY += lineH;
      });

      currentY += boxHeight;
      lineIdx += chunk.length;

      if (lineIdx < allLines.length) {
        isContinuation = true;
        addNewPage();
      } else {
        currentY += 3;
      }
    }
  };

  // 4. Numbered Sections — 100% FULL CONTENT, ZERO OVERFLOW
  renderFullSection('1) SITUAÇÃO-PROBLEMA', ficha.situacaoProblema || '', 'Nenhum conteúdo informado.');
  renderFullSection('2) HIPÓTESE', ficha.hipotese || '', 'Nenhum conteúdo informado.');
  renderFullSection('3) REFERÊNCIAS BIBLIOGRÁFICAS', ficha.bibliografia || '', 'Nenhuma referência informada.');

  // 5. Orientations Section — ALL orientations and FULL observation text
  const orientacoesList = Array.isArray(ficha.orientacoes) ? ficha.orientacoes : [];
  const displayOrientacoes = orientacoesList.length >= 2
    ? orientacoesList
    : [orientacoesList[0] || null, orientacoesList[1] || null];

  const oriColWidth = contentWidth / 2; // 91.5 mm
  const oriCol2X = marginX + oriColWidth;
  const oriLineH = 3.7;

  // Ensure header + first pair fit together nicely
  ensureSpace(32);

  pdf.setFillColor(255, 255, 255);
  pdf.setDrawColor(15, 23, 42);
  pdf.setLineWidth(0.35);
  pdf.rect(marginX, currentY, contentWidth, 5.6, 'FD');
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8);
  pdf.setTextColor(15, 23, 42);
  pdf.text(
    `REGISTRO DE ORIENTAÇÕES PRESENCIAIS (TOTAL: ${orientacoesList.length} ORIENTAÇÃO(ÕES))`,
    marginX + 2.5,
    currentY + 3.9
  );
  currentY += 5.6;

  for (let i = 0; i < displayOrientacoes.length; i += 2) {
    const leftOri = displayOrientacoes[i];
    const rightOri = i + 1 < displayOrientacoes.length ? displayOrientacoes[i + 1] : undefined;

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.8);
    const leftBoxInnerW = (rightOri !== undefined ? oriColWidth : contentWidth) - 6.5;
    const leftObsLines = wrapPreservingParagraphs(
      leftOri?.observacao || '',
      leftBoxInnerW,
      'Sem observações registradas.'
    );
    const rightObsLines = rightOri !== undefined
      ? wrapPreservingParagraphs(rightOri?.observacao || '', oriColWidth - 6.5, 'Sem observações registradas.')
      : [];

    const maxObsCount = Math.max(leftObsLines.length, rightObsLines.length, 2);
    const neededRowH = Math.max(26, (maxObsCount * oriLineH) + 21.5);

    if (currentY + neededRowH > maxContentY) {
      addNewPage();
      // Repeat section banner on continuation page
      pdf.setFillColor(255, 255, 255);
      pdf.setDrawColor(15, 23, 42);
      pdf.setLineWidth(0.35);
      pdf.rect(marginX, currentY, contentWidth, 5.6, 'FD');
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(8);
      pdf.setTextColor(15, 23, 42);
      pdf.text('REGISTRO DE ORIENTAÇÕES PRESENCIAIS (CONTINUAÇÃO)', marginX + 2.5, currentY + 3.9);
      currentY += 5.6;
    }

    const rowHeight = Math.min(neededRowH, maxContentY - currentY);

    const renderOriBox = (colX: number, boxW: number, title: string, ori: any, obsLines: string[]) => {
      pdf.setFillColor(255, 255, 255);
      pdf.setDrawColor(148, 163, 184);
      pdf.setLineWidth(0.3);
      pdf.rect(colX, currentY, boxW, rowHeight, 'FD');

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(8);
      pdf.setTextColor(15, 23, 42);
      pdf.text(title, colX + 3, currentY + 4.3);

      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.2);
      pdf.setTextColor(100, 116, 139);
      const formattedDate = ori?.data
        ? sanitizePdfText(ori.data.includes('-') ? ori.data.split('-').reverse().join('/') : ori.data)
        : '-';
      const formattedTime = ori?.horario ? sanitizePdfText(ori.horario) : '-';
      pdf.text(`Data: ${formattedDate}  |  Horário: ${formattedTime}`, colX + 3, currentY + 8.3);

      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.8);
      pdf.setTextColor(15, 23, 42);
      let obsY = currentY + 12.6;
      const badgeReserveY = currentY + rowHeight - 7.5;
      obsLines.forEach((line) => {
        if (obsY <= badgeReserveY) {
          if (line !== '') {
            pdf.text(line, colX + 3, obsY);
          }
          obsY += oriLineH;
        }
      });

      // Status Badge anchored cleanly at bottom of the orientation box (100% WinAnsi safe)
      const isVal = Boolean(ori?.confirmado);
      const badgeY = currentY + rowHeight - 6.2;
      const badgeW = boxW - 6;
      const badgeH = 4.6;

      if (isVal) {
        pdf.setFillColor(240, 253, 244);
        pdf.setDrawColor(187, 247, 208);
        pdf.rect(colX + 3, badgeY, badgeW, badgeH, 'FD');
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(6.8);
        pdf.setTextColor(21, 128, 61);
        pdf.text('VALIDADO PELO ORIENTADOR', colX + (boxW / 2), badgeY + 3.2, { align: 'center' });
      } else {
        pdf.setFillColor(254, 252, 232);
        pdf.setDrawColor(254, 240, 138);
        pdf.rect(colX + 3, badgeY, badgeW, badgeH, 'FD');
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(6.8);
        pdf.setTextColor(161, 98, 7);
        pdf.text('PENDENTE DE VALIDAÇÃO', colX + (boxW / 2), badgeY + 3.2, { align: 'center' });
      }
    };

    if (rightOri !== undefined) {
      renderOriBox(marginX, oriColWidth, `${i + 1}ª Orientação Presencial`, leftOri, leftObsLines);
      renderOriBox(oriCol2X, oriColWidth, `${i + 2}ª Orientação Presencial`, rightOri, rightObsLines);
    } else {
      renderOriBox(marginX, contentWidth, `${i + 1}ª Orientação Presencial`, leftOri, leftObsLines);
    }

    currentY += rowHeight;
  }

  currentY += 3.5;

  // 6. Parecer do Professor Orientador — 100% FULL TEXT
  if (ficha.parecerOrientador?.trim()) {
    renderFullSection(
      'PARECER DO PROFESSOR ORIENTADOR',
      `"${ficha.parecerOrientador.trim()}"`,
      '',
      true
    );
  }

  // 7. Signature Block (Right aligned, kept intact on page)
  ensureSpace(32);
  const sigY = Math.max(currentY + 16, currentY < 235 && pdf.getNumberOfPages() === 1 ? 256 : currentY + 16);
  const orientadorSig = ficha.assinaturaUrl || getSignatureForProfessor(ficha.professorOrientador);

  if (orientadorSig) {
    try {
      pdf.addImage(orientadorSig, 'PNG', 151, sigY - 13, 24, 12);
    } catch {
      // ignore
    }
  }

  pdf.setDrawColor(7, 21, 38);
  pdf.setLineWidth(0.4);
  pdf.line(134, sigY, 192, sigY);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.8);
  pdf.setTextColor(15, 23, 42);
  pdf.text(sanitizePdfText(ficha.professorOrientador || 'Assinatura do Professor Orientador'), 163, sigY + 3.5, { align: 'center' });

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7);
  pdf.setTextColor(100, 116, 139);
  pdf.text('Professor(a) Orientador(a)', 163, sigY + 7, { align: 'center' });

  // 8. Official Footer + Page Numbering on EVERY page
  const totalPages = pdf.getNumberOfPages();
  const formattedFooterDate = sanitizePdfText(
    new Date().toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: 'long',
      year: 'numeric'
    })
  );

  for (let p = 1; p <= totalPages; p++) {
    pdf.setPage(p);
    pdf.setDrawColor(226, 232, 240);
    pdf.setLineWidth(0.25);
    pdf.line(marginX, 278.5, pageWidth - marginX, 278.5);

    pdf.setFontSize(7.2);
    pdf.setFont('helvetica', 'italic');
    pdf.setTextColor(100, 116, 139);
    pdf.text(`São Paulo, ${formattedFooterDate}`, 105, 283, { align: 'center' });

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(7.2);
    pdf.setTextColor(15, 23, 42);
    pdf.text('Project Maket by Mister Roger 2026', 105, 287.5, { align: 'center' });

    if (totalPages > 1) {
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7);
      pdf.setTextColor(100, 116, 139);
      pdf.text(`Página ${p} de ${totalPages}`, pageWidth - marginX, 287.5, { align: 'right' });
    }
  }

  return pdf.output('blob');
}

/**
 * Safely triggers browser download of a blob without iframe/window navigation.
 */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    try {
      if (document.body.contains(link)) {
        document.body.removeChild(link);
      }
      URL.revokeObjectURL(url);
    } catch {
      // ignore cleanup error
    }
  }, 2000);
}

/**
 * Downloads single page PDF directly from Ficha data.
 */
export async function generatePdf(fichaOrElement: FichaTCC | string, customFileNameOrFicha?: string | FichaTCC): Promise<void> {
  let ficha: FichaTCC;
  let customFileName: string | undefined;

  if (typeof fichaOrElement === 'object' && fichaOrElement !== null) {
    ficha = fichaOrElement;
    if (typeof customFileNameOrFicha === 'string') {
      customFileName = customFileNameOrFicha;
    }
  } else if (typeof customFileNameOrFicha === 'object' && customFileNameOrFicha !== null) {
    ficha = customFileNameOrFicha;
  } else {
    throw new Error('Dados da ficha TCC não fornecidos.');
  }

  const defaultFileName = getFichaExportFilename(ficha, 'pdf');
  const fileName = customFileName ? (customFileName.endsWith('.pdf') ? customFileName : `${customFileName}.pdf`) : defaultFileName;

  const blob = buildNativeJsPdfBlob(ficha);
  downloadBlob(blob, fileName);
}

export async function exportToPdf(
  fichaOrElement: string | FichaTCC,
  customFileName?: string,
  fichaFallback?: FichaTCC
): Promise<void> {
  let ficha: FichaTCC | undefined;

  if (typeof fichaOrElement === 'object' && fichaOrElement !== null) {
    ficha = fichaOrElement;
  } else if (fichaFallback) {
    ficha = fichaFallback;
  }

  if (ficha) {
    const defaultFileName = getFichaExportFilename(ficha, 'pdf');
    const fileName = customFileName ? (customFileName.endsWith('.pdf') ? customFileName : `${customFileName}.pdf`) : defaultFileName;
    const blob = buildNativeJsPdfBlob(ficha);
    downloadBlob(blob, fileName);
    return;
  }

  const fileName = `${customFileName || 'FICHA DE TCC'}.pdf`;
  try {
    const element = findTargetElement(typeof fichaOrElement === 'string' ? fichaOrElement : undefined);
    const canvas = await renderElementToCanvas(element);
    const imgData = canvas.toDataURL('image/jpeg', 0.98);
    const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

    const pdfWidth = pdf.internal.pageSize.getWidth();
    const pdfHeight = pdf.internal.pageSize.getHeight();

    const ratio = Math.min(pdfWidth / (canvas.width / 2), pdfHeight / (canvas.height / 2));
    const renderWidth = (canvas.width / 2) * ratio;
    const renderHeight = (canvas.height / 2) * ratio;
    const xOffset = (pdfWidth - renderWidth) / 2;
    const yOffset = 0;

    pdf.addImage(imgData, 'JPEG', xOffset, yOffset, renderWidth, renderHeight);
    const blob = pdf.output('blob');
    downloadBlob(blob, fileName);
  } catch (err) {
    console.error('Falha na captura de tela para PDF:', err);
  }
}

export async function generatePdfFile(elementId: string, customFileName?: string, fichaFallback?: FichaTCC): Promise<File | null> {
  const defaultFileName = fichaFallback ? getFichaExportFilename(fichaFallback, 'pdf') : 'FICHA DE TCC.pdf';
  const fileName = customFileName ? (customFileName.endsWith('.pdf') ? customFileName : `${customFileName}.pdf`) : defaultFileName;

  if (fichaFallback) {
    const blob = buildNativeJsPdfBlob(fichaFallback);
    return new File([blob], fileName, { type: 'application/pdf' });
  }

  try {
    const element = findTargetElement(elementId);
    const canvas = await renderElementToCanvas(element);
    const imgData = canvas.toDataURL('image/jpeg', 0.98);
    const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

    const pdfWidth = pdf.internal.pageSize.getWidth();
    const pdfHeight = pdf.internal.pageSize.getHeight();

    const ratio = Math.min(pdfWidth / (canvas.width / 2), pdfHeight / (canvas.height / 2));
    const renderWidth = (canvas.width / 2) * ratio;
    const renderHeight = (canvas.height / 2) * ratio;
    const xOffset = (pdfWidth - renderWidth) / 2;
    const yOffset = 0;

    pdf.addImage(imgData, 'JPEG', xOffset, yOffset, renderWidth, renderHeight);
    const blob = pdf.output('blob');
    return new File([blob], fileName, { type: 'application/pdf' });
  } catch (err) {
    console.error('Falha ao gerar arquivo PDF:', err);
    return null;
  }
}

export async function generatePdfBase64(elementId: string, _customFileName?: string, fichaFallback?: FichaTCC): Promise<string> {
  if (fichaFallback) {
    const blob = buildNativeJsPdfBlob(fichaFallback);
    return new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.readAsDataURL(blob);
    });
  }

  try {
    const element = findTargetElement(elementId);
    const canvas = await renderElementToCanvas(element);
    const imgData = canvas.toDataURL('image/jpeg', 0.98);
    const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

    const pdfWidth = pdf.internal.pageSize.getWidth();
    const pdfHeight = pdf.internal.pageSize.getHeight();

    const ratio = Math.min(pdfWidth / (canvas.width / 2), pdfHeight / (canvas.height / 2));
    const renderWidth = (canvas.width / 2) * ratio;
    const renderHeight = (canvas.height / 2) * ratio;
    const xOffset = (pdfWidth - renderWidth) / 2;
    const yOffset = 0;

    pdf.addImage(imgData, 'JPEG', xOffset, yOffset, renderWidth, renderHeight);
    return pdf.output('datauristring');
  } catch (err) {
    console.error('Falha ao gerar PDF Base64:', err);
    throw err;
  }
}

export async function printDirectly(elementId: string = 'ficha-preview-container', fichaFallback?: FichaTCC): Promise<void> {
  const targetElement = document.getElementById(elementId) || document.querySelector(`[id="${elementId}"]`);

  // 1. Build a clean printable HTML document
  let contentHtml = '';
  if (targetElement) {
    contentHtml = targetElement.outerHTML;
  } else if (fichaFallback) {
    // If not found, use a fallback layout message
    contentHtml = `<div style="padding: 20px; font-family: sans-serif;"><h2>Ficha de Acompanhamento TCC - ${fichaFallback.nomeAluno || 'Aluno'}</h2><p>Por favor, utilize o botão Exportar PDF para salvar sua ficha.</p></div>`;
  }

  const fullHtml = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>Impressão - Ficha de Acompanhamento TCC</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 8mm 10mm;
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
      color-adjust: exact !important;
    }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #0f172a;
      font-family: Arial, Helvetica, sans-serif;
    }
    .print-container, #${elementId} {
      width: 100% !important;
      max-width: 100% !important;
      min-height: auto !important;
      box-shadow: none !important;
      border: 1px solid #94a3b8 !important;
      margin: 0 auto !important;
      padding: 16px 20px !important;
      background: #ffffff !important;
    }
    img {
      max-width: 100% !important;
    }
    @media print {
      body {
        padding: 0;
      }
      .no-print {
        display: none !important;
      }
    }
  </style>
</head>
<body>
  ${contentHtml}
</body>
</html>`;

  try {
    const printIframe = document.createElement('iframe');
    printIframe.style.position = 'fixed';
    printIframe.style.right = '0';
    printIframe.style.bottom = '0';
    printIframe.style.width = '0';
    printIframe.style.height = '0';
    printIframe.style.border = '0';
    document.body.appendChild(printIframe);
    const iframeDoc = printIframe.contentWindow?.document;
    if (iframeDoc) {
      iframeDoc.open();
      iframeDoc.write(fullHtml);
      iframeDoc.close();
      setTimeout(() => {
        try {
          printIframe.contentWindow?.focus();
          printIframe.contentWindow?.print();
        } catch {
          window.print();
        }
        setTimeout(() => {
          if (document.body.contains(printIframe)) {
            document.body.removeChild(printIframe);
          }
        }, 3000);
      }, 350);
      return;
    }
  } catch {
    window.focus();
    window.print();
  }
}
