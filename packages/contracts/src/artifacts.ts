import { z } from 'zod';
import { Id } from './common.ts';

/** Explanation videos and slides earlier versions of the app made; new ones are not made in the app. */
export const ArtifactScope = z.object({ courseId: Id, kind: z.enum(['video', 'slides']), weekId: Id.optional(), assignmentId: Id.optional() });
export type ArtifactScope = z.infer<typeof ArtifactScope>;
export const ArtifactFile = z.enum(['pptx', 'pdf', 'mp4']);
export type ArtifactFile = z.infer<typeof ArtifactFile>;
export const MadeArtifact = z.object({ id: Id, scope: ArtifactScope, createdAt: z.string(), title: z.string(), files: z.array(ArtifactFile) });
export type MadeArtifact = z.infer<typeof MadeArtifact>;
