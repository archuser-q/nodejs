import * as monitorService from '../../services/admin/monitor.service.js';
import { LOCATION_MAX_AGE_MINUTES } from '../../services/matching/candidate.js';

export const map = async (req, res) => {
  res.json(await monitorService.getMapData({ locationMaxAgeMinutes: LOCATION_MAX_AGE_MINUTES }));
};
