import { CustomerPref, LeadsGenerationStatus } from "../../models/CustomerPref";
import { getLeadGenLogger, withLeadGenContext } from "../../utils/leadGenLogger";
import { fullenrichLeadGen } from "../fullenrich/fullenrichLeadGen";

export const runLeadGeneration = async (
  userId: string,
  totalLeads: number,
  restart?: boolean,
  expand?: boolean,
  trigger: string = "unknown",
) => {
  return withLeadGenContext(
    userId,
    { version: "fullenrich", trigger, restart: Boolean(restart), expand: Boolean(expand) },
    async () => {
      const log = getLeadGenLogger();
      try {
        const customer = await CustomerPref.findOne({ where: { userId } });
        if (customer?.leadsGenerationStatus === LeadsGenerationStatus.ONGOING) {
          log.info(
            { totalLeads, restart: Boolean(restart), expand: Boolean(expand) },
            "Lead generation already in progress for this user, skipping new generation request",
          );
          return null;
        }

        log.info(
          {
            totalLeads,
            restart: Boolean(restart),
            expand: Boolean(expand),
            provider: "fullenrich",
          },
          "Lead generation requested, running Fullenrich lead search",
        );
        const startedAt = Date.now();
        const result = await fullenrichLeadGen(userId, totalLeads, restart, expand);
        log.info(
          { durationMs: Date.now() - startedAt, success: result !== null },
          "Lead generation run finished",
        );
        return result;
      } catch (error) {
        log.error(error, "Error running lead generation");
        return null;
      }
    },
  );
};
