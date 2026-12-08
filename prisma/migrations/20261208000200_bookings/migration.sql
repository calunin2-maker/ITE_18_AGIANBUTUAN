-- CreateTable
CREATE TABLE "booking_statuses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(50) NOT NULL,
    "description" TEXT,

    CONSTRAINT "booking_statuses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bookings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tourist_id" UUID NOT NULL,
    "service_id" UUID NOT NULL,
    "booking_status_id" UUID NOT NULL,
    "scheduled_date" DATE NOT NULL,
    "scheduled_time" TIME(0),
    "total_amount" DECIMAL(12,2) NOT NULL,
    "booking_source" VARCHAR(20) NOT NULL DEFAULT 'SYSTEM',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "bookings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "booking_statuses_name_key" ON "booking_statuses"("name");

-- CreateIndex
CREATE INDEX "bookings_tourist_id_created_at_id_idx" ON "bookings"("tourist_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "bookings_service_id_created_at_id_idx" ON "bookings"("service_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "bookings_booking_status_id_idx" ON "bookings"("booking_status_id");

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_tourist_id_fkey" FOREIGN KEY ("tourist_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_booking_status_id_fkey" FOREIGN KEY ("booking_status_id") REFERENCES "booking_statuses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bookings" ADD CONSTRAINT "bookings_total_amount_nonnegative" CHECK ("total_amount" >= 0);
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_booking_source_valid" CHECK ("booking_source" IN ('SYSTEM', 'EXTERNAL'));

INSERT INTO "booking_statuses" ("name") VALUES ('Pending');
