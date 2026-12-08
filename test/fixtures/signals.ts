import { SIGNAL_STEPS, SENSOR_RANGE, EPSILON } from './constants';

export function quantizeSignal(reading: number): number {
  const stepsPerVolt = SIGNAL_STEPS / SENSOR_RANGE;
  return Math.floor(reading * stepsPerVolt + EPSILON) / stepsPerVolt;
}

export function remainder(x: number, y: number): number {
  return x % y;
}
