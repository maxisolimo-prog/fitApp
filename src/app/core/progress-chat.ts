import type { Exercise } from './models';
import { normalizeProgressNumbers } from './progress-speech-numbers';
import { normalizeSearch } from './routine-library';
import { validSetValues } from './workout-utils';

export interface PendingSeries {
  exercise: Exercise;
  count: number;
  weight?: number;
}

export type ProgressMessage =
  | { kind: 'weight'; weight: number }
  | { kind: 'sets'; exercise: Exercise; reps: number[]; weight?: number }
  | ({ kind: 'missing-reps' } & PendingSeries)
  | { kind: 'finish' | 'summary' | 'question' | 'cancel-series' }
  | { kind: 'error'; message: string };

const bodyWeight = /^(?:(?:hoy )?(?:peso|mi peso(?: corporal)?(?: es)?|registre mi peso(?: de)?)\s*[:=]?\s*)(\d+(?:[.,]\d+)?)\s*(?:kg|kilos?|kilogramos?)?$/;
const exerciseAliases: Record<string, readonly string[]> = {
  'bench-press': ['press banca'],
};
const seriesLimits = 'Podés cargar hasta 30 series, con 1 a 999 repeticiones por serie y una carga de 0 a 2.000 kg.';

export function parseProgressMessage(raw: string, exercises: readonly Exercise[], pending?: PendingSeries): ProgressMessage {
  const text = normalizeProgressNumbers(normalizeSearch(raw).replace(/[.!]+$/, '').replace(/\s+/g, ' '));
  if (!text.includes('?') && /^(?:(?:terminar|guardar|cerrar|termine|guarda|cerra)(?: y guardar)? (?:mi |la )?(?:sesion|entrenamiento)|termine de entrenar)$/.test(text)) return { kind: 'finish' };
  if (/^(?:¿?como (?:voy|va mi progreso)\??|(?:mostrame |ver )?mi progreso)$/.test(text)) return { kind: 'summary' };

  const measurement = text.match(bodyWeight);
  if (measurement) return { kind: 'weight', weight: Number(measurement[1].replace(',', '.')) };
  if (text.includes('?') || text.includes('¿')) return { kind: 'question' };
  if (pending && /^(?:cancelar?|olvidate)(?: la carga)?$/.test(text)) return { kind: 'cancel-series' };

  const entry = text.replace(/^(?:hoy )?(?:hice |registre |anota |anotame )/, '');
  const leading = entry.match(/^(\d+\s*(?:series?|serian))\s+(?:de\s+)?/);
  const named = entry.slice(leading?.[0].length ?? 0);
  const matches = exercises.flatMap(exercise => [normalizeSearch(exercise.name), ...(exerciseAliases[exercise.id] ?? [])]
    .map(name => ({ exercise, name })))
    .filter(({ name }) => named === name || (named.startsWith(name) && /^[ :,]/.test(named.slice(name.length))));
  matches.sort((a, b) => b.name.length - a.name.length);
  if (!matches.length) return pending ? parseSeriesReply(entry, pending) : { kind: 'question' };
  const { exercise, name } = matches[0];
  if (matches[1]?.name === name) return { kind: 'error', message: 'Hay más de un ejercicio con ese nombre. Elegilo desde el catálogo.' };

  const details = named.slice(name.length).replace(/^[ :,]+/, '');
  const values = leading && details ? `${leading[1]} ${details}` : leading?.[1] ?? details;
  if (!values || !/^\d/.test(values)) return { kind: 'question' };
  if (exercise.tracking === 'duration') return { kind: 'error', message: 'Ese ejercicio se registra por tiempo. Podés cargarlo desde la sesión.' };

  const declared = values.match(/^(\d+)\s*(?:series?|serian)\b\s*(?:de\b\s*|[:,]\s*)?/);
  const count = declared ? Number(declared[1]) : undefined;
  const series = values.slice(declared?.[0].length ?? 0);
  const load = series.match(/(?:^|\s+)(?:con\s+)?(?:carga\s+(?:de\s+)?|lastre\s+(?:de\s+)?)?(\d+(?:[.,]\d+)?)\s*(?:kg|kilos?|kilogramos?)$/);
  const weight = load ? Number(load[1].replace(',', '.')) : undefined;
  if ((count !== undefined && (count < 1 || count > 30)) || !validSetValues(1, weight ?? 0)) {
    return { kind: 'error', message: seriesLimits };
  }
  const repsText = load ? series.slice(0, load.index) : series;
  if (!repsText && count !== undefined) return { kind: 'missing-reps', exercise, count, weight };
  const sameReps = declared?.[0].includes(' de ') ? repsText.match(/^(\d+) (?:reps|repeticiones)$/) : null;
  const reps = sameReps && count !== undefined ? Array<number>(count).fill(Number(sameReps[1])) : parseRepetitions(repsText, count);
  if (!reps) {
    return { kind: 'error', message: `Escribí el ejercicio y las repeticiones por serie. Por ejemplo, «${exercise.name}, 3 series de 10, 5 y 4».` };
  }
  return validateSeries(exercise, reps, count, weight);
}

/** Show recognized content in the same words and numbers the log will use. Leave other drafts editable. */
export function correctProgressDictation(raw: string, exercises: readonly Exercise[], pending?: PendingSeries): string {
  const text = raw.trim().replace(/\s+/g, ' ');
  const message = parseProgressMessage(text, exercises, pending);
  const kg = (value: number) => `${String(value).replace('.', ',')} kg`;
  switch (message.kind) {
    case 'weight': return `Peso ${kg(message.weight)}`;
    case 'missing-reps':
      return `${message.exercise.name}, ${message.count} ${message.count === 1 ? 'serie' : 'series'}${message.weight === undefined ? '' : ` con ${kg(message.weight)}`}`;
    case 'sets':
      return `${message.exercise.name}, ${message.reps.length} ${message.reps.length === 1 ? 'serie' : 'series'} de ${message.reps.join(', ')}${message.weight === undefined ? '' : ` con ${kg(message.weight)}`}`;
    case 'finish': return 'Guardá mi sesión';
    case 'summary': return '¿Cómo voy?';
    default: return text;
  }
}

function parseSeriesReply(text: string, { exercise, count, weight }: PendingSeries): ProgressMessage {
  const reps = parseRepetitions(text, count);
  if (reps) return validateSeries(exercise, reps, count, weight);
  return { kind: 'question' };
}

function parseRepetitions(text: string, count?: number): number[] | null {
  const values = text.replace(/^de /, '').replace(/\s+(?:reps|repeticiones)$/, '');
  const repeated = values.match(/^(\d+)\s+(?:(?:reps|repeticiones)\s+)?(?:en cada una|cada una|por serie|en todas)$/);
  if (repeated && count !== undefined) return Array<number>(count).fill(Number(repeated[1]));
  if (!/^\d+(?:(?:,\s*(?:y )?| y | )\d+)*$/.test(values)) return null;
  return values.match(/\d+/g)!.map(Number);
}

function validateSeries(exercise: Exercise, reps: number[], count?: number, weight?: number): ProgressMessage {
  if (count !== undefined && count !== reps.length) {
    return { kind: 'error', message: count === 1
      ? 'Indicá las repeticiones de la única serie.'
      : `Indicá las repeticiones de cada una de las ${count} series. Recibí ${reps.length} ${reps.length === 1 ? 'valor' : 'valores'}.` };
  }
  if (reps.length > 30 || reps.some(rep => !validSetValues(rep, weight ?? 0))) {
    return { kind: 'error', message: seriesLimits };
  }
  return { kind: 'sets', exercise, reps, ...(weight === undefined ? {} : { weight }) };
}
