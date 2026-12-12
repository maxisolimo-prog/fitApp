import { Component, computed, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { WeightRecord } from '../core/models';
import { progressPeriodLabel, progressPeriods, progressPeriodStart, type ProgressPeriod } from '../core/progress-period';
import { WorkoutStore } from '../core/workout-store';
import { localDate, parseLocalDate } from '../core/workout-utils';
import { IconComponent } from '../icon.component';

@Component({
  selector: 'app-weight-progress',
  imports: [FormsModule, IconComponent],
  template: `
    <section class="page" aria-labelledby="body-weight-title">
      <button type="button" class="back" (click)="closed.emit()"><app-icon name="left" />Mi progreso</button>
      <header class="page-head">
        <h1 id="body-weight-title" tabindex="-1">Peso corporal</h1>
        <p class="lead">Cargá tu peso y seguí su evolución por fecha.</p>
      </header>

      <form class="card" aria-labelledby="body-weight-form-title" (ngSubmit)="save()" novalidate>
        <h2 id="body-weight-form-title" tabindex="-1">{{ editingDate ? 'Editar medición' : 'Registrar peso corporal' }}</h2>
        <div class="weight-fields">
          <label class="field"><span>Peso corporal (kg)</span><input id="body-weight-value" name="weightValue" type="number"
            [(ngModel)]="weightValue" min="1" max="500" step="any" inputmode="decimal" required></label>
          <label class="field"><span>Fecha</span><input name="weightDate" type="date" [(ngModel)]="weightDate" [readOnly]="!!editingDate" required></label>
        </div>
        @if (error()) { <p class="form-error" role="alert">{{ error() }}</p> }
        <div class="actions">
          <button type="submit" class="btn btn-primary">{{ editingDate ? 'Guardar cambios' : 'Guardar medición' }}</button>
          @if (editingDate) { <button type="button" class="btn btn-secondary" (click)="cancelEdit()">Cancelar</button> }
        </div>
        <p class="muted small" role="status">{{ feedback() }}</p>
      </form>

      <article class="card" aria-labelledby="body-weight-chart-title">
        <div class="weight-chart-header">
          <h2 id="body-weight-chart-title" tabindex="-1">Evolución</h2>
          <div class="segmented progress-periods" role="group" aria-label="Período de peso corporal">
            @for (option of periods; track option) {
              <button type="button" [class.is-active]="period() === option" [attr.aria-pressed]="period() === option"
                (click)="period.set(option)">{{ periodLabel(option) }}</button>
            }
          </div>
        </div>
        @if (chart(); as plot) {
          <svg class="weight-chart" viewBox="0 0 520 204" role="img" aria-labelledby="weight-plot-title">
            <title id="weight-plot-title">Peso corporal por fecha, {{ records().length }} {{ records().length === 1 ? 'medición' : 'mediciones' }}. Los valores se detallan en Mediciones.</title>
            <text x="4" y="14" class="chart-label">kg</text>
            @for (tick of plot.ticks; track tick.y) {
              <line x1="72" x2="493" [attr.y1]="tick.y" [attr.y2]="tick.y" class="chart-grid" />
              <text x="64" [attr.y]="tick.y + 5" class="chart-label" text-anchor="end">{{ axisFormat.format(tick.weight) }}</text>
            }
            @if (plot.points.length > 1) { <polyline class="chart-line" [attr.points]="plot.line" /> }
            @for (point of plot.dots; track point.date) {
              <circle class="chart-point" [attr.cx]="point.x" [attr.cy]="point.y" r="4.5"><title>{{ dateLabel(point.date) }} · {{ format.format(point.weight) }} kg</title></circle>
            }
            @for (point of plot.dates; track point.date) {
              <text class="chart-label" [attr.x]="point.x" y="193"
                [attr.text-anchor]="plot.dates.length === 1 ? 'middle' : $first ? 'start' : 'end'">{{ shortDate(point.date) }}</text>
            }
          </svg>
        } @else {
          @if (store.weights().length) {
            <p class="muted">No hay mediciones en este período.</p>
            <button type="button" class="link" (click)="period.set('all')">Ver todas las mediciones</button>
          } @else {
            <p class="muted">Registrá tu primera medición para verla acá.</p>
          }
        }
      </article>

      @if (records().length) {
        <article class="card" aria-labelledby="measurements-title">
          <h2 id="measurements-title">Mediciones</h2>
          <table class="data-table weight-table">
            <thead><tr><th scope="col">Fecha</th><th scope="col">Peso (kg)</th><th scope="col"><span class="sr-only">Acción</span></th></tr></thead>
            <tbody>
              @for (record of newest(); track record.id) {
                <tr>
                  <th scope="row">{{ compactDate(record.date) }}</th>
                  <td class="tabular">{{ format.format(record.weight) }}</td>
                  <td><button type="button" class="link" [id]="'edit-weight-' + record.date"
                    [attr.aria-label]="'Editar medición del ' + dateLabel(record.date)" (click)="edit(record)">Editar</button></td>
                </tr>
              }
            </tbody>
          </table>
        </article>
      }
    </section>
  `,
  styles: `
    .weight-chart-header { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; }
    .weight-chart-header > h2 { margin: 0; }
    .weight-chart { display: block; width: 100%; max-height: 320px; }
    .chart-grid { stroke: var(--line); stroke-dasharray: 3 5; }
    .chart-line { fill: none; stroke: var(--strong); stroke-width: 2.5px; stroke-linejoin: round; }
    .chart-point { fill: var(--surface); stroke: var(--strong); stroke-width: 2px; }
    .chart-label { fill: var(--ink-2); font-family: inherit; font-size: 16px; }
    @media (max-width: 480px) { .chart-label { font-size: 22px; } }
    .weight-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; max-width: 420px; }
    .weight-fields input { min-width: 0; }
    @media (max-width: 360px) { .weight-fields { grid-template-columns: minmax(0, 1fr); } }
    .weight-table th, .weight-table td { padding-inline: 6px; }
    .weight-table th:first-child, .weight-table td:first-child { padding-inline-start: 0; }
    .weight-table th:last-child, .weight-table td:last-child { padding-inline-end: 0; text-align: right; }
    [role=status]:empty { display: none; }
  `,
})
export class WeightProgressComponent {
  readonly closed = output<void>();
  readonly store = inject(WorkoutStore);
  readonly periods = progressPeriods;
  readonly periodLabel = progressPeriodLabel;
  readonly period = signal<ProgressPeriod>(4);
  readonly error = signal('');
  readonly feedback = signal('');
  readonly format = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 });
  readonly axisFormat = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });
  private readonly shortFormat = new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'short' });
  private readonly fullFormat = new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'short', year: 'numeric' });
  private readonly compactFormat = new Intl.DateTimeFormat('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  weightValue: number | null = null;
  weightDate = localDate();
  editingDate: string | null = null;

  readonly records = computed(() => {
    const records = this.store.weights();
    const start = progressPeriodStart(this.period());
    if (!start) return records;
    const end = localDate();
    return records.filter(record => record.date >= start && record.date <= end);
  });
  readonly newest = computed(() => [...this.records()].reverse());
  readonly chart = computed(() => {
    const records = this.records();
    if (!records.length) return null;
    const weights = records.map(record => record.weight);
    const min = Math.min(...weights);
    const max = Math.max(...weights);
    const padding = Math.max(0.5, (max - min) * 0.15);
    const low = Math.max(0, min - padding);
    const high = max + padding;
    const start = Date.parse(records[0].date);
    const span = Date.parse(records[records.length - 1].date) - start;
    const points = records.map(record => ({
      ...record,
      x: span ? 72 + (Date.parse(record.date) - start) / span * 421 : 282.5,
      y: 165 - (record.weight - low) / (high - low) * 140,
    }));
    const dates = points.length === 1 ? points : [points[0], points[points.length - 1]];
    return {
      points, dates, dots: points.length <= 84 ? points : dates,
      line: points.map(point => `${point.x},${point.y}`).join(' '),
      ticks: [0, 1, 2, 3].map(index => ({ weight: high - index / 3 * (high - low), y: 25 + index / 3 * 140 })),
    };
  });

  shortDate(date: string) { return this.shortFormat.format(parseLocalDate(date)!); }
  dateLabel(date: string) { return this.fullFormat.format(parseLocalDate(date)!); }
  compactDate(date: string) { return this.compactFormat.format(parseLocalDate(date)!); }

  edit(record: WeightRecord) {
    this.editingDate = this.weightDate = record.date;
    this.weightValue = record.weight;
    this.error.set('');
    this.feedback.set('');
    document.getElementById('body-weight-value')?.focus();
  }

  cancelEdit() {
    const date = this.editingDate;
    this.resetForm();
    if (date) this.focusMeasurement(date);
  }

  save() {
    const date = this.editingDate ?? this.weightDate;
    if (this.weightValue === null || !this.store.addWeight(this.weightValue, date)) {
      this.error.set(this.weightValue === null ? 'Ingresá el peso corporal en kg.' : this.store.actionError() ?? 'Revisá el peso y la fecha.');
      return;
    }
    const updated = !!this.editingDate;
    this.resetForm();
    this.feedback.set(updated ? 'Medición actualizada.' : 'Medición guardada.');
    if (updated) this.focusMeasurement(date);
  }

  private focusMeasurement(date: string) {
    setTimeout(() => (document.getElementById(`edit-weight-${date}`) ?? document.getElementById('body-weight-value'))?.focus());
  }

  private resetForm() {
    this.editingDate = null;
    this.weightValue = null;
    this.weightDate = localDate();
    this.error.set('');
  }
}
