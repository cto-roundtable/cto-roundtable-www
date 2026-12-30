variable "project_id" {
  description = "GCP project ID"
  type        = string
  default     = "cto-roundtable"
}

variable "region" {
  description = "Default GCP region"
  type        = string
  default     = "europe-north1"
}

variable "domain" {
  description = "Primary domain"
  type        = string
  default     = "ctoroundtable.no"
}

variable "image_tag" {
  description = <<-EOT
    Artifact Registry tag for the www container image. Cloud Build
    (cloudbuild.yaml) deploys the running revision as www:$COMMIT_SHA on every
    push to main and is the source of truth for the live image. This variable is
    only the tag tofu uses to CREATE the service the first time — pass a real,
    already-pushed SHA at bootstrap (`-var image_tag=<sha>`). After creation the
    Cloud Run resource ignores image drift (see lifecycle.ignore_changes), so
    tofu never reverts Cloud Build's deploys. It must reference a tag that
    actually exists — Cloud Build never pushes ":latest".
  EOT
  type        = string
  default     = "latest"
}

variable "pii_enabled" {
  description = <<-EOT
    Wire NUXT_PII_KEYS (secret www-pii-key) and NUXT_PII_READER_PERSON_IDS into the
    service. On since 2026-12-29, when www-pii-key got its first version. In a new
    project it must be false until the secret has a version (main.tf, "National ID
    numbers"): a revision pointing at a secret with no version does not start.
  EOT
  type        = bool
  default     = true
}

variable "pii_reader_person_ids" {
  description = "persons.id of who may decrypt national ID numbers (the stiftelse export). Snorre only (2026-12-21)."
  type        = list(string)
  default     = ["ffef15b7-b23e-4fde-bbf2-69e2e177c56b"]
}
