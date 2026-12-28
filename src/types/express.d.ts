import { JwtPayload } from "jsonwebtoken";
import { OrganizationContext } from "../utils/organizationContext";

declare module "express-serve-static-core" {
  interface Request {
    user?: JwtPayload;
    /** Set by userAuth, so routes never look it up again. */
    organization?: OrganizationContext;
    file?: Express.Multer.File;
    files?:
      | Express.Multer.File[]
      | { [fieldname: string]: Express.Multer.File[] };
  }
}
