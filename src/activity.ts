export type DayActivity = {
  day: string;
  onlineMs: number;
  activeMs: number;
  distance: number;
};

export type ServerActivity = {
  unallocatedMs: number;
  from: number;
  to: number;
  days: DayActivity[];
  midnights: number[];
  // A step changes at this instant and lasts until the next event.
  timeline: [time: number, players: number][];
  // Display only. The weekly averages still use the observed timeline above.
  presence: [time: number, online: number, idle: number][];
};

export type PersonalActivity = {
  from:number;
  to:number;
  starts:number[];
  unallocatedMs: number;
  days: DayActivity[];
  arrivals: number[];
};
