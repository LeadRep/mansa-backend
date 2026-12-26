import { Op } from "sequelize";
import { sendEmail } from "../../../configs/email/emailConfig";
import { getPreferredLanguage } from "../../../controllers/leadsController/introMail";
import logger from "../../../logger";
import { CustomerPref } from "../../../models/CustomerPref";
import Moment from "../../../models/Moment";
import MomentSetting from "../../../models/MomentSetting";
import Users from "../../../models/Users";
import { findActiveMomentUsers } from "./activeUsers";
import { getMomentView, wantedMoves, watchedFirst } from "./view";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_LISTED = 5;

const escapeHtml = (value: unknown): string =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const TEXTS = {
  en: {
    subject: (n: number) => (n === 1 ? "1 new job move to review" : `${n} new job moves to review`),
    hello: (name: string) => `Hi ${name},`,
    intro: "These people match your profile and recently changed jobs:",
    was: "previously",
    watched: "On your watchlist",
    ready: "Message drafted",
    more: (n: number) => `and ${n} more`,
    button: "Review moves",
    why: "You get this email because Moments is on for your organization. You can turn it off on the Moments page.",
  },
  fr: {
    subject: (n: number) => (n === 1 ? "1 nouveau mouvement à examiner" : `${n} nouveaux mouvements à examiner`),
    hello: (name: string) => `Bonjour ${name},`,
    intro: "Ces personnes correspondent à votre profil et ont récemment changé de poste :",
    was: "auparavant",
    watched: "Sur votre liste de suivi",
    ready: "Message rédigé",
    more: (n: number) => `et ${n} de plus`,
    button: "Examiner les mouvements",
    why: "Vous recevez cet e-mail car Moments est activé pour votre organisation. Vous pouvez le désactiver sur la page Mouvements.",
  },
};

export const buildBrief = (firstName: string, moments: Moment[], language: string, pageUrl: string, watch: string[] = []) => {
  const t = language === "fr" ? TEXTS.fr : TEXTS.en;
  const role = (title: string | null, company: string | null) => [title, company].filter(Boolean).join(" · ");
  const listed = moments.slice(0, MAX_LISTED);
  const extra = moments.length - listed.length;
  const lines = listed.map((m) => {
    const before = role(m.previous_title, m.previous_company_name);
    return { name: m.full_name, now: role(m.title, m.company_name), before: before && `${t.was} ${before}`, notes: [m.company_domain && watch.includes(m.company_domain) && t.watched, m.draft_body && t.ready].filter(Boolean).join(" · ") };
  });
  const text = [
    t.hello(firstName), "", t.intro, "",
    ...lines.map((l) => `- ${l.name}: ${l.now}${l.before ? ` (${l.before})` : ""}${l.notes ? ` - ${l.notes}` : ""}`),
    ...(extra ? [t.more(extra)] : []), "", `${t.button}: ${pageUrl}`, "", t.why,
  ].join("\n");
  const html = `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;color:#1e293b;max-width:600px;margin:0 auto;padding:20px;line-height:1.5">
<p>${escapeHtml(t.hello(firstName))}</p><p>${escapeHtml(t.intro)}</p>
${lines.map((l) => `<div style="border-top:1px solid #e2e8f0;padding:12px 0"><strong>${escapeHtml(l.name)}</strong><br>${escapeHtml(l.now)}${l.before ? `<br><span style="color:#64748b">${escapeHtml(l.before)}</span>` : ""}${l.notes ? `<br><span style="color:#0177D2">${escapeHtml(l.notes)}</span>` : ""}</div>`).join("\n")}
${extra ? `<p>${escapeHtml(t.more(extra))}</p>` : ""}
<p><a href="${escapeHtml(pageUrl)}" style="display:inline-block;background:#0177D2;color:#ffffff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:bold">${escapeHtml(t.button)}</a></p>
<p style="font-size:12px;color:#64748b">${escapeHtml(t.why)}</p></body></html>`;
  return { subject: t.subject(moments.length), text, html };
};

/** Returns whether an email was sent. Sends nothing when there is nothing new. */
export const sendBriefToUser = async (user: Users, appDomain: string): Promise<boolean> => {
  const [setting] = await MomentSetting.findOrCreate({ where: { user_id: user.id } });
  if (!setting.weekly_email) return false;

  const view = await getMomentView(user.id);
  const moments = await Moment.findAll({
    where: {
      user_id: user.id,
      status: "new",
      // People the user asked for themselves are not news to them.
      type: { [Op.ne]: "news" },
      createdAt: { [Op.gte]: new Date(Date.now() - 7 * DAY_MS) },
      [Op.and]: wantedMoves(view),
    } as any,
    order: watchedFirst(view),
  });
  if (!moments.length) return false;

  // Claimed in one statement, so a second server instance cannot send it again.
  const [claimed] = await MomentSetting.update(
    { last_brief_at: new Date() },
    {
      where: {
        user_id: user.id,
        weekly_email: true,
        last_brief_at: { [Op.or]: [{ [Op.is]: null as any }, { [Op.lt]: new Date(Date.now() - 6 * DAY_MS) }] },
      },
    }
  );
  if (!claimed) return false;

  const customerPref = await CustomerPref.findOne({ where: { userId: user.id } });
  const brief = buildBrief(user.firstName, moments, getPreferredLanguage(customerPref), `${appDomain}/moments`, view.watch);
  await sendEmail(user.email, brief.subject, brief.text, brief.html);
  return true;
};

export const runWeeklyBriefs = async (): Promise<void> => {
  const appDomain = String(process.env.APP_DOMAIN || "").replace(/\/$/, "");
  if (!appDomain) {
    logger.error("Moments briefs not sent: APP_DOMAIN is not set");
    return;
  }
  for (const user of await findActiveMomentUsers()) {
    try {
      await sendBriefToUser(user, appDomain);
    } catch (error) {
      logger.error({ err: error, userId: user.id }, "Moments brief failed");
    }
  }
};
