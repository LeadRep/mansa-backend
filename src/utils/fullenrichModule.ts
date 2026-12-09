import Users from "../models/Users";
import Organizations from "../models/Organizations";

export const isFullenrichEnabledForUser = async (userId: string): Promise<boolean> => {
  const user = await Users.findByPk(userId, {
    include: [{ model: Organizations, as: "organization", required: false }],
  });

  if (!user) {
    return false;
  }

  const plainUser = user.get({ plain: true }) as any;
  return Boolean(plainUser.organization?.fullenrichModule);
};

export const getUserFullenrichOrganization = async (userId: string) => {
  const user = await Users.findByPk(userId, {
    include: [{ model: Organizations, as: "organization", required: false }],
  });

  if (!user) {
    return null;
  }

  const plainUser = user.get({ plain: true }) as any;
  return plainUser.organization || null;
};
