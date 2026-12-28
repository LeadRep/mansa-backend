import { Response } from "express";
import { randomUUID } from "crypto";
import { isDeepStrictEqual } from "util";
import { JwtPayload } from "jsonwebtoken";
import sendResponse from "../../utils/http/sendResponse";
import { CustomerPref, LeadsGenerationStatus } from "../../models/CustomerPref";
import Users from "../../models/Users";
import { Leads, LeadStatus } from "../../models/Leads";
import {
  updatecustomerPreference,
} from "../../utils/services/ai/updateCustomerPrefPrompt";
import { AIResponse } from "../aiControllers/customerPreference";
import logger from "../../logger";
import { runLeadGeneration } from "../leadsController/leadGenSelector";
import { getAppSettingsObject } from "../../utils/lemlistIntegrationState";
import { FullenrichFilterValidationError, getFullenrichSearchFilters } from "../../utils/fullenrichSearchFilters";
import { newFullenrichSearchState } from "../../utils/fullenrichSearchState";
import { organizationPlanInclude, paidPlanOf } from "../../utils/organizationPlan";

export const updateCustomerPref = async (
  request: JwtPayload,
  response: Response
) => {
  const userId = request.user.id;
  const { ICP, BP, appSettings } = request.body;

  // Check if this is an ICP/BP update flow
  const isICPBPUpdate = ICP !== undefined || BP !== undefined;

  // Only require ICP and BP for ICP/BP update flow
  if (isICPBPUpdate && (!ICP || !BP)) {
    sendResponse(response, 400, "ICP and BP are required for preference updates");
    return;
  }

  try {
    if (isICPBPUpdate) getFullenrichSearchFilters(ICP, BP);
    const user = await Users.findByPk(userId, { include: [organizationPlanInclude] });
    const removeLimit = process.env.SKIP_LIMIT === "true";
    if (!removeLimit && !paidPlanOf(user)) {
      sendResponse(
        response,
        400,
        "You need to have a subscription to update preferences"
      );
      return;
    }
    // const customer = await CustomerPref.findOne({ where: { userId } });
    // const newICP = {
    //   industry: ICP.industry !== customer?.ICP.industry ? ICP.industry : "",
    //   company_size:
    //     ICP.company_size !== customer?.ICP.company_size ? ICP.company_size : "",
    //   business_model:
    //     ICP.business_model !== customer?.ICP.business_model
    //       ? ICP.business_model
    //       : "",
    //   revenue: ICP.revenue !== customer?.ICP.revenue ? ICP.revenue : "",
    //   tech_stack:
    //     ICP.tech_stack !== customer?.ICP.tech_stack ? ICP.tech_stack : "",
    //   growth_stage:
    //     ICP.growth_stage !== customer?.ICP.growth_stage ? ICP.growth_stage : "",
    //   pain_points:
    //     ICP.pain_points !== customer?.ICP.pain_points ? ICP.pain_points : "",
    //   buying_triggers:
    //     ICP.buying_triggers !== customer?.ICP.buying_triggers
    //       ? ICP.buying_triggers
    //       : "",
    //   decision_making_process:
    //     ICP.decision_making_process !== customer?.ICP.decision_making_process
    //       ? ICP.decision_making_process
    //       : "",
    // };
    // const newBP = {
    //   name: BP.name !== customer?.BP.name ? BP.name : "",
    //   role: BP.role !== customer?.BP.role ? BP.role : "",
    //   similar_titles:
    //     BP.similar_titles !== customer?.BP.similar_titles
    //       ? BP.similar_titles
    //       : "",
    //   person_seniorities:
    //     BP.person_seniorities !== customer?.BP.person_seniorities
    //       ? BP.person_seniorities
    //       : "",
    //   gender: BP.gender !== customer?.BP.gender ? BP.gender : "",
    //   department:
    //     BP.department !== customer?.BP.department ? BP.department : "",
    //   age_range: BP.age_range !== customer?.BP.age_range ? BP.age_range : "",
    //   occupation:
    //     BP.occupation !== customer?.BP.occupation ? BP.occupation : "",
    //   locations: BP.locations !== customer?.BP.locations ? BP.locations : "",
    //   education: BP.education !== customer?.BP.education ? BP.education : "",
    //   responsibilities:
    //     BP.responsibilities !== customer?.BP.responsibilities
    //       ? BP.responsibilities
    //       : "",
    //   income_level:
    //     BP.income_level !== customer?.BP.income_level ? BP.income_level : "",
    //   business_model:
    //     BP.business_model !== customer?.BP.business_model
    //       ? BP.business_model
    //       : "",
    //   challenges:
    //     BP.challenges !== customer?.BP.challenges ? BP.challenges : "",
    //   goals: BP.goals !== customer?.BP.goals ? BP.goals : "",
    //   buying_power:
    //     BP.buying_power !== customer?.BP.buying_power ? BP.buying_power : "",
    //   objections:
    //     BP.objections !== customer?.BP.objections ? BP.objections : "",
    //   preferred_communication_channel:
    //     BP.preferred_communication_channel !==
    //     customer?.BP.preferred_communication_channel
    //       ? BP.preferred_communication_channel
    //       : "",
    //   motivation:
    //     BP.motivation !== customer?.BP.motivation ? BP.motivation : "",
    //   buying_trigger:
    //     BP.buying_trigger !== customer?.BP.buying_trigger
    //       ? BP.buying_trigger
    //       : "",
    // };
    // logger.info("New ICP :", newICP);
    // logger.info("New BP:", newBP);
    // const newCustomerPref = await updatecustomerPreference(
    //   user?.companyName,
    //   user?.role,
    //   user?.website,
    //   user?.country,
    //   newICP,
    //   newBP
    // );
    const customer = await CustomerPref.findOne({ where: { userId } });
    if (!customer) {
      sendResponse(response, 404, "Customer preferences not found");
      return;
    }

    let shouldResetLeadGeneration = false;

    const updateData: any = {};

    // Handle ICP/BP updates if provided
    if (isICPBPUpdate) {
      const icpChanged = !isDeepStrictEqual(customer.ICP, ICP);
      const bpChanged = !isDeepStrictEqual(customer.BP, BP);
      shouldResetLeadGeneration = icpChanged || bpChanged;

      updateData.BP = BP;
      updateData.ICP = ICP;
    }

    // Include other optional fields if provided
    if (appSettings !== undefined) {
      const previousSettings = getAppSettingsObject(customer.appSettings);

      const nextSettings = getAppSettingsObject(appSettings);

      const previousIntegrations = previousSettings.integrations ?? {};
      const nextIntegrations = nextSettings.integrations ?? {};
      const previousLemlistLegacy = previousSettings.lemlist ?? previousSettings.Lemlist ?? {};
      const nextLemlistLegacy = nextSettings.lemlist ?? nextSettings.Lemlist ?? {};

      const previousLemlist = {
        ...(previousIntegrations.Lemlist ?? {}),
        ...previousLemlistLegacy,
        ...(previousIntegrations.lemlist ?? {}),
      };
      const nextLemlist = {
        ...(nextIntegrations.Lemlist ?? {}),
        ...nextLemlistLegacy,
        ...(nextIntegrations.lemlist ?? {}),
      };

      const mergedLemlist = { ...previousLemlist, ...nextLemlist };

      const cleanedPreviousSettings = { ...previousSettings };
      const cleanedNextSettings = { ...nextSettings };
      delete cleanedPreviousSettings.lemlist;
      delete cleanedPreviousSettings.Lemlist;
      delete cleanedNextSettings.lemlist;
      delete cleanedNextSettings.Lemlist;

      const cleanedPreviousIntegrations = { ...previousIntegrations };
      const cleanedNextIntegrations = { ...nextIntegrations };
      delete cleanedPreviousIntegrations.Lemlist;
      delete cleanedNextIntegrations.Lemlist;

      updateData.appSettings = {
        ...cleanedPreviousSettings,
        ...cleanedNextSettings,
        integrations: {
          ...cleanedPreviousIntegrations,
          ...cleanedNextIntegrations,
          lemlist: mergedLemlist,
        },
      };

      if (nextLemlist.connected === false) {
        updateData.lemlistApiKeyEncrypted = null;
      }
    }

    // Only reset lead generation if ICP or BP changed
    if (shouldResetLeadGeneration) {
      updateData.leadsGenerationStatus = LeadsGenerationStatus.NOT_STARTED;
      updateData.aiQueryParams = null;
      updateData.currentPage = 0;
      updateData.totalPages = 0;
      updateData.fullenrichSearchState = newFullenrichSearchState(ICP, BP, randomUUID());
    }




    await customer.update(updateData);

    // Only archive existing leads and trigger new generation if ICP or BP changed
    if (shouldResetLeadGeneration) {
      const hasSubscription = Boolean(paidPlanOf(user));
      const targetLeadCount = hasSubscription ? 20 : 10;

      // Archive existing leads before starting a new generation cycle.
      await Leads.update(
        { status: LeadStatus.VIEWED },
        { where: { owner_id: userId } }
      );

      sendResponse(response, 200, "Customer preferences updated successfully");

      runLeadGeneration(userId, targetLeadCount, true, false, "customer_pref_update").catch(
        (generationError: any) => {
          logger.error(
            generationError,
            "Error triggering lead generation after customer pref update"
          );
        }
      );

    } else {
      sendResponse(response, 200, "Customer preferences updated successfully");
    }
    return;
  } catch (error: any) {
    if (error instanceof FullenrichFilterValidationError) {
      sendResponse(response, 400, error.message);
      return;
    }
    logger.error(error, "Error updating customer preferences:");
    sendResponse(response, 500, "Internal Server Error", null), error.message;
    return;
  }
};
