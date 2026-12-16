import { NextRequest } from 'next/server';
import { studioGet, studioPost } from '../../../../../../lib/studio-api';
export const runtime = 'nodejs';
type Context = { params: Promise<{ workspaceId: string }> };
export async function GET(request: NextRequest, context: Context) { return studioGet(request, (await context.params).workspaceId); }
export async function POST(request: NextRequest, context: Context) { return studioPost(request, (await context.params).workspaceId); }
