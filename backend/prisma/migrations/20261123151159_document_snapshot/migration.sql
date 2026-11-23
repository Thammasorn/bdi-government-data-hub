-- CreateTable
CREATE TABLE "legal"."document_snapshot" (
    "id" UUID NOT NULL,
    "subject_type" "review"."SubjectType" NOT NULL,
    "subject_id" UUID NOT NULL,
    "document_type" VARCHAR(16) NOT NULL,
    "template_version_id" UUID NOT NULL,
    "snapshot_data" JSONB NOT NULL,
    "review_task_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,

    CONSTRAINT "document_snapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "document_snapshot_subject_type_subject_id_template_version__idx" ON "legal"."document_snapshot"("subject_type", "subject_id", "template_version_id");

-- CreateIndex
CREATE UNIQUE INDEX "document_snapshot_review_task_id_template_version_id_key" ON "legal"."document_snapshot"("review_task_id", "template_version_id");

-- AddForeignKey
ALTER TABLE "legal"."document_snapshot" ADD CONSTRAINT "document_snapshot_template_version_id_fkey" FOREIGN KEY ("template_version_id") REFERENCES "legal"."legal_document_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal"."document_snapshot" ADD CONSTRAINT "document_snapshot_review_task_id_fkey" FOREIGN KEY ("review_task_id") REFERENCES "review"."review_task"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
