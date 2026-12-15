// OpenAPI-compatible TypeScript definitions for the team diary endpoints (/api/v1/team/*).
// Derived from services/api/app/routers/team.py and services/api/app/schemas/diary.py until schema.d.ts is regenerated.

import type { components } from './schema';

export type TeamStudyStatus = components['schemas']['StudyStatus'];
export type TeamMediaStatus = components['schemas']['MediaStatus'];

export interface TeamDiarySchemas {
  DiaryMemberOut: {
    user_id: string;
    name: string;
  };
  DiaryTabWrite: {
    name: string;
    position?: number;
    base_version?: number | null;
  };
  DiaryTabOut: {
    id: string;
    study_id: string;
    owner_user_id: string | null;
    owner_name: string | null;
    name: string;
    position: number;
    version: number;
    created_at: string;
    updated_at: string;
    deleted_at: string | null;
  };
  DiaryMark: {
    media_id?: string | null;
    offset_ms: number;
    text: string;
  };
  DiaryMediaOut: {
    id: string;
    mime_type: string;
    size_bytes: number;
    status: TeamMediaStatus;
    url?: string | null;
    url_expires_at?: string | null;
    thumbnail_url?: string | null;
    position: number;
  };
  DiaryNoteWrite: {
    tab_id: string;
    kind?: 'note' | 'conversation';
    title?: string;
    body?: string;
    taken_at: string;
    latitude?: number | null;
    longitude?: number | null;
    accuracy_m?: number | null;
    weather?: Record<string, unknown> | null;
    marks?: TeamDiarySchemas['DiaryMark'][];
    media_ids?: string[];
    base_version?: number | null;
  };
  DiaryNoteOut: {
    id: string;
    study_id: string;
    tab_id: string;
    author_user_id: string | null;
    author_name: string | null;
    kind: 'note' | 'conversation';
    title: string;
    body: string;
    taken_at: string;
    latitude: number | null;
    longitude: number | null;
    accuracy_m: number | null;
    weather: Record<string, unknown> | null;
    marks: TeamDiarySchemas['DiaryMark'][];
    media: TeamDiarySchemas['DiaryMediaOut'][];
    version: number;
    created_at: string;
    updated_at: string;
    updated_by_user_id: string | null;
    updated_by_name: string | null;
    deleted_at: string | null;
  };
  DiaryUploadRequest: {
    note_id: string;
    mime_type: string;
    size_bytes: number;
    sha256: string;
  };
  DiaryUploadResponse: {
    media_object_id: string;
    upload_url: string;
    method: string;
    headers: Record<string, string>;
    expires_at: string;
  };
  TeamPairRequest: {
    code: string;
    label: string;
  };
  TeamStudySummaryOut: {
    id: string;
    title: string;
    status: TeamStudyStatus;
  };
  TeamUserSummaryOut: {
    id: string;
    name: string;
  };
  TeamPairOut: {
    device_token: string;
    device_id: string;
    study: TeamDiarySchemas['TeamStudySummaryOut'];
    user: TeamDiarySchemas['TeamUserSummaryOut'];
  };
  TeamMeOut: {
    device_id: string;
    study: TeamDiarySchemas['TeamStudySummaryOut'];
    user: TeamDiarySchemas['TeamUserSummaryOut'];
    members: TeamDiarySchemas['DiaryMemberOut'][];
  };
  DiaryChangesOut: {
    tabs: TeamDiarySchemas['DiaryTabOut'][];
    notes: TeamDiarySchemas['DiaryNoteOut'][];
    cursor: string;
  };
}

export interface TeamPaths {
  '/api/v1/team/pair': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: {
      parameters: {
        query?: never;
        header?: never;
        path?: never;
        cookie?: never;
      };
      requestBody: {
        content: {
          'application/json': TeamDiarySchemas['TeamPairRequest'];
        };
      };
      responses: {
        201: {
          headers: { [name: string]: unknown };
          content: {
            'application/json': TeamDiarySchemas['TeamPairOut'];
          };
        };
        422: {
          headers: { [name: string]: unknown };
          content: {
            'application/json': components['schemas']['HTTPValidationError'];
          };
        };
      };
    };
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/team/me': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: {
      parameters: {
        query?: never;
        header?: never;
        path?: never;
        cookie?: never;
      };
      requestBody?: never;
      responses: {
        200: {
          headers: { [name: string]: unknown };
          content: {
            'application/json': TeamDiarySchemas['TeamMeOut'];
          };
        };
      };
    };
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/team/me/unpair': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: {
      parameters: {
        query?: never;
        header?: never;
        path?: never;
        cookie?: never;
      };
      requestBody?: never;
      responses: {
        204: {
          headers: { [name: string]: unknown };
          content?: never;
        };
      };
    };
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/team/diary/changes': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: {
      parameters: {
        query?: {
          since?: string | null;
        };
        header?: never;
        path?: never;
        cookie?: never;
      };
      requestBody?: never;
      responses: {
        200: {
          headers: { [name: string]: unknown };
          content: {
            'application/json': TeamDiarySchemas['DiaryChangesOut'];
          };
        };
        422: {
          headers: { [name: string]: unknown };
          content: {
            'application/json': components['schemas']['HTTPValidationError'];
          };
        };
      };
    };
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/team/diary/tabs/{tab_id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put: {
      parameters: {
        query?: never;
        header?: never;
        path: {
          tab_id: string;
        };
        cookie?: never;
      };
      requestBody: {
        content: {
          'application/json': TeamDiarySchemas['DiaryTabWrite'];
        };
      };
      responses: {
        200: {
          headers: { [name: string]: unknown };
          content: {
            'application/json': TeamDiarySchemas['DiaryTabOut'];
          };
        };
        201: {
          headers: { [name: string]: unknown };
          content: {
            'application/json': TeamDiarySchemas['DiaryTabOut'];
          };
        };
      };
    };
    post?: never;
    delete: {
      parameters: {
        query?: never;
        header?: never;
        path: {
          tab_id: string;
        };
        cookie?: never;
      };
      requestBody?: never;
      responses: {
        204: {
          headers: { [name: string]: unknown };
          content?: never;
        };
      };
    };
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/team/diary/notes/{note_id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put: {
      parameters: {
        query?: never;
        header?: never;
        path: {
          note_id: string;
        };
        cookie?: never;
      };
      requestBody: {
        content: {
          'application/json': TeamDiarySchemas['DiaryNoteWrite'];
        };
      };
      responses: {
        200: {
          headers: { [name: string]: unknown };
          content: {
            'application/json': TeamDiarySchemas['DiaryNoteOut'];
          };
        };
        201: {
          headers: { [name: string]: unknown };
          content: {
            'application/json': TeamDiarySchemas['DiaryNoteOut'];
          };
        };
      };
    };
    post?: never;
    delete: {
      parameters: {
        query?: never;
        header?: never;
        path: {
          note_id: string;
        };
        cookie?: never;
      };
      requestBody?: never;
      responses: {
        204: {
          headers: { [name: string]: unknown };
          content?: never;
        };
      };
    };
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/team/diary/media/upload-url': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: {
      parameters: {
        query?: never;
        header?: never;
        path?: never;
        cookie?: never;
      };
      requestBody: {
        content: {
          'application/json': TeamDiarySchemas['DiaryUploadRequest'];
        };
      };
      responses: {
        201: {
          headers: { [name: string]: unknown };
          content: {
            'application/json': TeamDiarySchemas['DiaryUploadResponse'];
          };
        };
      };
    };
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
}
