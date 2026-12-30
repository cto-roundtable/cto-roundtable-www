# =============================================================================
# Cloud Run - CTO Roundtable Website (cto-roundtable-www)
#
# Nuxt 4 SSR app with Neon Postgres backend.
# Deployed via `gcloud builds submit` + `gcloud run deploy`.
#
# Global resources (DNS zone, Artifact Registry, project APIs) are in
# ctoroundtable-hq/infrastructure/tofu/
# =============================================================================

# Reference the shared Artifact Registry from HQ
data "google_artifact_registry_repository" "docker" {
  location      = var.region
  repository_id = "ctoroundtable"
}

# -----------------------------------------------------------------------------
# Service account
# -----------------------------------------------------------------------------

resource "google_service_account" "www" {
  account_id   = "www-cloudrun"
  display_name = "Cloud Run - www"
  description  = "Service account for cto-roundtable-www Cloud Run service"
}

# -----------------------------------------------------------------------------
# Secrets (shells only — values managed via gcloud CLI)
#
#   gcloud secrets versions add www-database-url --data-file=-
#   gcloud secrets versions add www-posthog-token --data-file=-
# -----------------------------------------------------------------------------

resource "google_secret_manager_secret" "database_url" {
  secret_id = "www-database-url"
  replication {
    auto {}
  }
}

resource "google_secret_manager_secret" "posthog_token" {
  secret_id = "www-posthog-token"
  replication {
    auto {}
  }
}

resource "google_secret_manager_secret" "resend_api_key" {
  secret_id = "www-resend-api-key"
  replication {
    auto {}
  }
}

resource "google_secret_manager_secret" "session_secret" {
  secret_id = "www-session-secret"
  replication {
    auto {}
  }
}

# These two were created with gcloud and wired to the service by hand, so tofu
# did not know about them. That was not harmless: google_cloud_run_v2_service
# reconciles the whole container spec, so the first `tofu apply` after they were
# set would have REMOVED NUXT_INGEST_API_KEY and NUXT_SLACK_SIGNING_SECRET from
# the running service, taking down Slack activity ingest and the ingest API
# without any error to notice it by.
#
# They already exist, so they are adopted rather than created. The import blocks
# below do that as part of plan/apply (OpenTofu >= 1.6), which keeps the
# adoption in the repo instead of in someone's shell history. Declaring them as
# plain resources without importing would fail with "already exists".
resource "google_secret_manager_secret" "ingest_api_key" {
  secret_id = "www-ingest-api-key"
  replication {
    auto {}
  }
}

resource "google_secret_manager_secret" "slack_signing_secret" {
  secret_id = "www-slack-signing-secret"
  replication {
    auto {}
  }
}

import {
  to = google_secret_manager_secret.ingest_api_key
  id = "projects/cto-roundtable/secrets/www-ingest-api-key"
}

import {
  to = google_secret_manager_secret.slack_signing_secret
  id = "projects/cto-roundtable/secrets/www-slack-signing-secret"
}

# Grant the service account access to secrets
resource "google_secret_manager_secret_iam_member" "database_url" {
  secret_id = google_secret_manager_secret.database_url.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.www.email}"
}

resource "google_secret_manager_secret_iam_member" "posthog_token" {
  secret_id = google_secret_manager_secret.posthog_token.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.www.email}"
}

resource "google_secret_manager_secret_iam_member" "resend_api_key" {
  secret_id = google_secret_manager_secret.resend_api_key.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.www.email}"
}

resource "google_secret_manager_secret_iam_member" "session_secret" {
  secret_id = google_secret_manager_secret.session_secret.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.www.email}"
}

# Both bindings already exist, granted outside tofu. iam_member is
# non-authoritative, so re-declaring the same member is idempotent and does not
# disturb anything else on the secret.
resource "google_secret_manager_secret_iam_member" "ingest_api_key" {
  secret_id = google_secret_manager_secret.ingest_api_key.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.www.email}"
}

# -----------------------------------------------------------------------------
# National ID numbers (CTORI confirmation step, ctori-4 item formation, Snorre
# 2026-12-21: "make sure that it's all encrypted ... Only I can see it").
#
# The AES-256-GCM keys the portal encrypts fødselsnummer / personnummer with before
# they reach Neon (server/utils/pii.ts). Value format: "1:<base64 of 32 random bytes>"
# (rotation: "1:<old>,2:<new>"; the highest encrypts).
#
# The key lives in SNORRE'S OWN Google Cloud project (var.pii_key_secret), not here:
# several people and the agent box's tofu-runner can read every secret in this
# project, which breaks "only I can see it" (found 2026-12-30). There, only Snorre
# reads it, plus the www service account on that one secret. He creates it and gives
# that access himself; tofu only points at it. Without the key the stored numbers
# cannot be read by anyone, so it is never deleted while there are numbers.
#
# Honest limit: whoever can deploy code as the www service account could still make
# the portal reveal it. That is a deploy, which leaves a trace, not a quiet read.
#
# google_secret_manager_secret.pii_key below is the first key (29 Dec 2026), never
# used on a real number. Remove it, and its accessor, once the service runs on the
# new one.
# -----------------------------------------------------------------------------

resource "google_secret_manager_secret" "pii_key" {
  secret_id = "www-pii-key"
  replication {
    auto {}
  }
}

resource "google_secret_manager_secret_iam_member" "pii_key" {
  secret_id = google_secret_manager_secret.pii_key.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.www.email}"
}

resource "google_secret_manager_secret_iam_member" "slack_signing_secret" {
  secret_id = google_secret_manager_secret.slack_signing_secret.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.www.email}"
}

# -----------------------------------------------------------------------------
# Cloud Run service
# -----------------------------------------------------------------------------

resource "google_cloud_run_v2_service" "www" {
  name     = "cto-roundtable-www"
  location = var.region

  template {
    service_account = google_service_account.www.email

    scaling {
      # Live value, adopted rather than converged away. The service has run with
      # one warm instance since it was set with gcloud; tofu declared 0, so the
      # first apply after that would have flipped the portal to scale-to-zero and
      # handed members a cold start on the first request after idle. Same class of
      # drift as the three env vars above: the running config was right, the
      # declaration was stale.
      min_instance_count = 1
      max_instance_count = 2
    }

    containers {
      image = "${var.region}-docker.pkg.dev/${var.project_id}/${data.google_artifact_registry_repository.docker.repository_id}/www:${var.image_tag}"

      ports {
        container_port = 8080
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "512Mi"
        }
        cpu_idle = true # Scale to zero
      }

      env {
        name  = "NODE_ENV"
        value = "production"
      }

      env {
        name  = "NUXT_POSTHOG_HOST"
        value = "https://eu.i.posthog.com"
      }

      env {
        name  = "NUXT_GCS_INVESTOR_UPDATES_BUCKET"
        value = google_storage_bucket.investor_updates.name
      }

      env {
        name  = "NUXT_GCS_BOARD_PROTOCOLS_BUCKET"
        value = google_storage_bucket.board_protocols.name
      }

      env {
        name  = "NUXT_GCS_DEAL_DOCUMENTS_BUCKET"
        value = google_storage_bucket.deal_documents.name
      }

      # Canonical public origin for magic-link URLs. Live value is
      # https://www.ctoroundtable.no; without it validate-config falls back to
      # the request Host header, which server/api/auth is explicit about not
      # wanting for auth links.
      env {
        name  = "NUXT_SITE_URL"
        value = "https://www.${var.domain}"
      }

      # Sweden admission votes (/member/sweden/admission, server/utils/swedenAdmission.ts):
      # Sweden's own switch, independent of Norway's NUXT_ADMISSIONS_ENABLED, which stays
      # unset. Snorre 2026-12-01: go live so a manager can start the first vote (Nils
      # Hagberg). On, Sweden's six voters see the page and the two managers can start votes;
      # nothing is opened, mailed or posted by switching it on.
      env {
        name  = "NUXT_ADMISSIONS_SWEDEN_ENABLED"
        value = "true"
      }

      env {
        name = "NUXT_DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.database_url.secret_id
            version = "latest"
          }
        }
      }

      env {
        name = "NUXT_PUBLIC_POSTHOG_TOKEN"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.posthog_token.secret_id
            version = "latest"
          }
        }
      }

      env {
        name = "NUXT_RESEND_API_KEY"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.resend_api_key.secret_id
            version = "latest"
          }
        }
      }

      # National ID numbers: only once the key has a version (see www-pii-key above).
      dynamic "env" {
        for_each = var.pii_enabled ? [1] : []
        content {
          name = "NUXT_PII_KEYS"
          value_source {
            secret_key_ref {
              secret  = var.pii_key_secret
              version = "latest"
            }
          }
        }
      }

      # Who may decrypt them (the stiftelse export): person ids, not secret. Snorre only.
      dynamic "env" {
        for_each = var.pii_enabled ? [1] : []
        content {
          name  = "NUXT_PII_READER_PERSON_IDS"
          value = join(",", var.pii_reader_person_ids)
        }
      }

      env {
        name = "NUXT_SESSION_SECRET"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.session_secret.secret_id
            version = "latest"
          }
        }
      }

      env {
        name = "NUXT_INGEST_API_KEY"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.ingest_api_key.secret_id
            version = "latest"
          }
        }
      }

      env {
        name = "NUXT_SLACK_SIGNING_SECRET"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.slack_signing_secret.secret_id
            version = "latest"
          }
        }
      }
    }
  }

  depends_on = [
    google_secret_manager_secret.database_url,
    google_secret_manager_secret.posthog_token,
    google_secret_manager_secret.resend_api_key,
    google_secret_manager_secret.session_secret,
    google_secret_manager_secret.ingest_api_key,
    google_secret_manager_secret.slack_signing_secret,
  ]

  lifecycle {
    # Cloud Build (cloudbuild.yaml) deploys new revisions with www:$COMMIT_SHA
    # on every push to main. tofu manages the rest of the service but must not
    # fight CI over the image tag — otherwise a later `tofu apply` would revert
    # the live revision to var.image_tag (a stale/bootstrap tag).
    ignore_changes = [
      template[0].containers[0].image,
      # The same CI writes the revision labels build-started and commit-sha
      # (scripts/cloudbuild-deploy.sh, the deploy-order guard) and gcloud's client
      # fields; a tofu apply must not wipe them (seen in the plan for the Sweden flag,
      # 2026-12-01).
      template[0].labels,
      client,
      client_version,
    ]
  }
}

# Allow unauthenticated access (public website)
resource "google_cloud_run_v2_service_iam_member" "public" {
  name     = google_cloud_run_v2_service.www.name
  location = google_cloud_run_v2_service.www.location
  role     = "roles/run.invoker"
  member   = "allUsers"
}

# -----------------------------------------------------------------------------
# Domain mapping (ctoroundtable.no → Cloud Run)
# Google-managed SSL certificate, auto-renewed.
# DNS records pointing here are managed in HQ tofu (dns.tf).
# -----------------------------------------------------------------------------

resource "google_cloud_run_domain_mapping" "root" {
  name     = var.domain
  location = var.region

  metadata {
    namespace = var.project_id
  }

  spec {
    route_name = google_cloud_run_v2_service.www.name
  }
}

resource "google_cloud_run_domain_mapping" "www" {
  name     = "www.${var.domain}"
  location = var.region

  metadata {
    namespace = var.project_id
  }

  spec {
    route_name = google_cloud_run_v2_service.www.name
  }
}

# -----------------------------------------------------------------------------
# Cloud Build - CI/CD pipeline (GitHub → build → deploy)
# -----------------------------------------------------------------------------

resource "google_cloudbuild_trigger" "www_deploy" {
  name        = "www-deploy-on-push"
  description = "Build and deploy www to Cloud Run on push to main"
  location    = var.region

  github {
    owner = "cto-roundtable"
    name  = "cto-roundtable-www"

    push {
      branch = "^main$"
    }
  }

  filename = "cloudbuild.yaml"

  service_account = "projects/${var.project_id}/serviceAccounts/${google_service_account.www_cloudbuild.email}"

  depends_on = [google_project_iam_member.cloudbuild_run_admin]
}

# Dedicated service account for Cloud Build deployments
resource "google_service_account" "www_cloudbuild" {
  account_id   = "www-cloudbuild"
  display_name = "Cloud Build - www deploy"
  description  = "Service account for Cloud Build www CI/CD pipeline"
}

# Cloud Build SA needs to deploy to Cloud Run
resource "google_project_iam_member" "cloudbuild_run_admin" {
  project = var.project_id
  role    = "roles/run.admin"
  member  = "serviceAccount:${google_service_account.www_cloudbuild.email}"
}

# Cloud Build SA needs to push/pull images from Artifact Registry
resource "google_project_iam_member" "cloudbuild_ar_writer" {
  project = var.project_id
  role    = "roles/artifactregistry.writer"
  member  = "serviceAccount:${google_service_account.www_cloudbuild.email}"
}

# Cloud Build SA needs to act as the Cloud Run service account
resource "google_service_account_iam_member" "cloudbuild_acts_as_www" {
  service_account_id = google_service_account.www.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.www_cloudbuild.email}"
}

# Cloud Build SA needs logging permissions
resource "google_project_iam_member" "cloudbuild_logs" {
  project = var.project_id
  role    = "roles/logging.logWriter"
  member  = "serviceAccount:${google_service_account.www_cloudbuild.email}"
}

# -----------------------------------------------------------------------------
# Outputs
# -----------------------------------------------------------------------------

output "url" {
  description = "Cloud Run URL for the website"
  value       = google_cloud_run_v2_service.www.uri
}

output "docker_image" {
  description = "Full Docker image path"
  value       = "${var.region}-docker.pkg.dev/${var.project_id}/${data.google_artifact_registry_repository.docker.repository_id}/www:${var.image_tag}"
}
