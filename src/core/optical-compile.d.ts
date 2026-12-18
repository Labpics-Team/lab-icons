import type { OpticalAxes, OpticalPath, OpticalScalar } from './optical-sampling.js';

export interface OpticalSourcePath {
  d: string;
  fillRule?: OpticalPath['fillRule'];
  strokeWidth?: number;
  strokeLinecap?: 'round' | 'butt';
}

export interface OpticalMaster {
  readonly weight: number;
  readonly opsz: number;
  readonly paths: readonly OpticalSourcePath[];
}

export declare function compileOpticalGrid(input: {
  axes: OpticalAxes;
  source: readonly OpticalSourcePath[];
  masters: readonly OpticalMaster[];
}): { axes: OpticalAxes; paths: readonly OpticalPath[] };
export declare function opticalScalar(base: number, at: (w: number, o: number) => number): OpticalScalar;
export declare function applyOpticalCorrections(input: {
  axes: OpticalAxes;
  masters: readonly OpticalMaster[];
  corrections?: readonly { weight: number; opsz: number;
    paths: readonly { pathIndex: number; delta: readonly number[] }[] }[];
}): readonly OpticalMaster[];
