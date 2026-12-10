/**
 * Compatibility re-export — programmatic video jobs now render with V3.
 * Prefer importing from `@/lib/video/programmatic/job`.
 */
export {
  VideoRenderError,
  __resetVideoRenderJobsForTests,
  enqueueVideoRenderJob,
  getVideoRenderJob,
  listVideoRenderJobs,
  type VideoRenderJob,
} from "@/lib/video/programmatic/job";
