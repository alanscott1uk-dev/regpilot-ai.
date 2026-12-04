export type ReadinessInput={
 database:'healthy'|'unavailable';
 workspace:boolean;
 monitoring:string;
 requireMonitoring?:boolean;
};
export type ReadinessResult={
 ready:boolean;
 database:'healthy'|'unavailable';
 monitoring:string;
 problems:string[];
};
export declare function evaluateReadiness(input:ReadinessInput):ReadinessResult;
