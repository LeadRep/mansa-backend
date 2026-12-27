import type { FirmSource } from "../types";
import americas from "./americas";
import asiaPacific from "./asiaPacific";
import europe from "./europe";
import world from "./global";

/** Order matters on a first import: the best sources create the firms, the others complete them. */
export const FIRM_SOURCES: FirmSource[] = [...world.slice(0, 1), ...europe, ...americas, ...asiaPacific, ...world.slice(1)];
