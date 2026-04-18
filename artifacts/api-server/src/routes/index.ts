import { Router, type IRouter } from "express";
import healthRouter from "./health.js";
import killswitchRouter from "./killswitch.js";

const router: IRouter = Router();

router.use(healthRouter);
router.use(killswitchRouter);

export default router;
