const small = [
  'cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve',
  'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciseis', 'diecisiete',
  'dieciocho', 'diecinueve', 'veinte', 'veintiuno', 'veintidos', 'veintitres',
  'veinticuatro', 'veinticinco', 'veintiseis', 'veintisiete', 'veintiocho', 'veintinueve',
];
const tens = ['treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const hundreds = ['ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos'];

const unitsPattern = small.slice(1, 10).join('|');
const tensPattern = `(?:${tens.join('|')})(?: y (?:${unitsPattern}))?`;
const lowerPattern = `(?:${tensPattern}|${small.join('|')})`;
const hundredPattern = `cien|${hundreds.join('|')}`;
const words = new RegExp(`\\b(?:(?<thousand>(?:(?<thousands>${lowerPattern}) )?mil)(?: (?<afterMil>${hundredPattern}))?(?: (?<rest>${lowerPattern}))?|(?<hundred>${hundredPattern})(?: (?<lower>${lowerPattern}))?|(?<small>${lowerPattern}))\\b`, 'g');

function underHundred(words: string): number {
  const [ten, unit] = words.split(' y ');
  const index = tens.indexOf(ten);
  return index < 0 ? small.indexOf(ten) : (index + 3) * 10 + (unit ? small.indexOf(unit) : 0);
}

/** Normalize Spanish number words in text that has already been lowercased and stripped of accents. */
export function normalizeProgressNumbers(text: string): string {
  return text
    .replace(/\b(?:un|una)(?= (?:series?|reps|repeticiones?|kg|kilos?|kilogramos?)\b)/g, 'uno')
    .replace(/\bveintiun(?= (?:series?|reps|repeticiones?|kg|kilos?|kilogramos?)\b)/g, 'veintiuno')
    .replace(words, (...match: unknown[]) => {
      const { thousand, thousands, afterMil, hundred, rest, lower, small } = match.at(-1) as Record<string, string | undefined>;
      const hundredsWord = afterMil ?? hundred;
      const high = thousand ? (thousands ? underHundred(thousands) : 1) * 1000 : 0;
      const middle = hundredsWord === 'cien' ? 100 : hundredsWord ? (hundreds.indexOf(hundredsWord) + 1) * 100 : 0;
      const last = rest ?? lower ?? small;
      return String(high + middle + (last ? underHundred(last) : 0));
    })
    .replace(/\b(\d+) (?:coma|punto) (\d+)(?=\s*(?:kg|kilos?|kilogramos?)\b)/g, '$1,$2')
    .replace(/\b(\d+)\s*(kg|kilos?|kilogramos?) y medio\b/g, '$1,5 $2');
}
