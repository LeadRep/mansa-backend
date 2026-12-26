import { literal, Op, Order, WhereOptions } from "sequelize";
import { database } from "../../../configs/database/database";
import MomentSetting, { DEFAULT_WINDOW_DAYS, MoveTypes } from "../../../models/MomentSetting";
import { FirmLists, getFirmLists } from "./firms";

/** Everything the user chose about which moves to see, with defaults filled in. */
export type MomentView = FirmLists & {
  weekly_email: boolean;
  offer: string | null;
  window_days: number;
  move_types: MoveTypes;
};

export const getMomentView = async (userId: string): Promise<MomentView> => {
  const [lists, setting] = await Promise.all([
    getFirmLists(userId),
    MomentSetting.findByPk(userId, { attributes: ["weekly_email", "offer", "window_days", "move_types"] }),
  ]);
  return {
    ...lists,
    weekly_email: setting?.weekly_email ?? true,
    offer: setting?.offer ?? null,
    window_days: setting?.window_days ?? DEFAULT_WINDOW_DAYS,
    move_types: setting?.move_types ?? "all",
  };
};

/**
 * Conditions for moves the user wants to see. Applied when reading, so a change
 * takes effect at once and moves already paid for come back when it is undone.
 */
export const wantedMoves = ({ hide, window_days, move_types }: MomentView): WhereOptions[] => [
  ...(hide.length
    ? [{ company_domain: { [Op.or]: [{ [Op.is]: null as any }, { [Op.notIn]: hide }] } }]
    : []),
  ...(move_types !== "all" ? [{ type: [move_types, "news"] }] : []),
  // Measured from when the move was found, so a move does not disappear while it waits for review.
  ...(window_days < DEFAULT_WINDOW_DAYS
    ? [literal(`("type" = 'news' OR "started_on" >= "createdAt"::date - ${Number(window_days)})`) as any]
    : []),
];

/** Moves to watched firms first, then the newest. */
export const watchedFirst = ({ watch }: FirmLists): Order => [
  ...(watch.length
    ? [[
        literal(`CASE WHEN "company_domain" IN (${watch.map((d) => database.escape(d)).join(", ")}) THEN 0 ELSE 1 END`),
        "ASC",
      ] as [any, string]]
    : []),
  ["started_on", "DESC"],
  ["createdAt", "DESC"],
];
