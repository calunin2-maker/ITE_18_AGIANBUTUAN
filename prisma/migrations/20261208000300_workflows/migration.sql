BEGIN;

INSERT INTO booking_statuses (name) VALUES ('Confirmed'), ('Cancelled'), ('Completed')
ON CONFLICT (name) DO NOTHING;

CREATE TABLE booking_link_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tourist_id uuid NOT NULL REFERENCES users(id),
  service_id uuid NOT NULL REFERENCES services(id),
  external_reference varchar(150) NOT NULL CHECK (length(trim(external_reference)) > 0),
  scheduled_date date NOT NULL,
  scheduled_time time,
  status varchar(20) NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Approved','Rejected')),
  reviewer_id uuid REFERENCES users(id),
  booking_id uuid UNIQUE REFERENCES bookings(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  CHECK ((status = 'Approved') = (booking_id IS NOT NULL)),
  CHECK ((status = 'Pending') = (reviewer_id IS NULL AND reviewed_at IS NULL))
);
CREATE UNIQUE INDEX booking_link_reference_unique ON booking_link_requests (service_id, lower(external_reference));

CREATE TABLE disruption_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(100) NOT NULL UNIQUE
);
INSERT INTO disruption_types (name) VALUES
  ('Road Closure'), ('Road Construction'), ('Traffic Congestion'),
  ('Road Accident'), ('Road Obstruction'), ('Inaccessible Road');

CREATE TABLE disruptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  disruption_type_id uuid NOT NULL REFERENCES disruption_types(id),
  reported_by_user_id uuid NOT NULL REFERENCES users(id),
  reviewed_by_user_id uuid REFERENCES users(id),
  title varchar(150) NOT NULL,
  road_name varchar(150) NOT NULL,
  location_description text NOT NULL,
  latitude numeric(10,7) CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(10,7) CHECK (longitude BETWEEN -180 AND 180),
  started_at timestamptz,
  expected_end_at timestamptz,
  verified_at timestamptz,
  status varchar(24) NOT NULL DEFAULT 'Pending Verification'
    CHECK (status IN ('Pending Verification','Verified','Rejected','Resolved')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expected_end_at > started_at)
);

CREATE TABLE disruption_descriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  disruption_id uuid NOT NULL REFERENCES disruptions(id),
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  category varchar(40) NOT NULL CHECK (category IN ('Incident Description','Road Condition','Tourist Impact','Resolution Details')),
  description text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE disruption_media (
  id uuid PRIMARY KEY,
  disruption_id uuid NOT NULL REFERENCES disruptions(id),
  uploaded_by_user_id uuid NOT NULL REFERENCES users(id),
  original_filename varchar(255) NOT NULL,
  mime_type varchar(80) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE disruption_updates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  disruption_id uuid NOT NULL REFERENCES disruptions(id),
  updated_by_user_id uuid NOT NULL REFERENCES users(id),
  previous_status varchar(24),
  new_status varchar(24) NOT NULL,
  update_description text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE service_availability_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id uuid NOT NULL REFERENCES services(id),
  disruption_id uuid REFERENCES disruptions(id),
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  starts_on date NOT NULL,
  ends_on date NOT NULL CHECK (ends_on >= starts_on),
  reason text NOT NULL,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX availability_service_dates ON service_availability_blocks (service_id, starts_on, ends_on) WHERE ended_at IS NULL;

CREATE TABLE affected_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  disruption_id uuid NOT NULL REFERENCES disruptions(id),
  booking_id uuid NOT NULL REFERENCES bookings(id),
  identified_by_user_id uuid NOT NULL REFERENCES users(id),
  identified_at timestamptz NOT NULL DEFAULT now(),
  remarks text,
  UNIQUE (disruption_id, booking_id)
);

CREATE TABLE rescheduling_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  affected_booking_id uuid NOT NULL REFERENCES affected_bookings(id),
  requested_by_user_id uuid NOT NULL REFERENCES users(id),
  status varchar(20) NOT NULL DEFAULT 'Pending'
    CHECK (status IN ('Pending','In Progress','Accepted','Rejected','Cancelled','Expired','Completed')),
  request_reason text NOT NULL,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((closed_at IS NULL) = (status IN ('Pending','In Progress','Accepted')))
);
CREATE UNIQUE INDEX one_active_rescheduling_request
ON rescheduling_requests (affected_booking_id) WHERE closed_at IS NULL;

CREATE TABLE rescheduling_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rescheduling_request_id uuid NOT NULL REFERENCES rescheduling_requests(id),
  proposed_by_user_id uuid NOT NULL REFERENCES users(id),
  status varchar(20) NOT NULL DEFAULT 'Pending'
    CHECK (status IN ('Pending','Accepted','Rejected','Withdrawn','Expired')),
  alternative_date date NOT NULL,
  alternative_time time,
  alternative_location text,
  additional_cost numeric(12,2) NOT NULL DEFAULT 0 CHECK (additional_cost >= 0),
  remarks text,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'Accepted') = (accepted_at IS NOT NULL))
);
CREATE UNIQUE INDEX one_accepted_offer_per_request
ON rescheduling_offers (rescheduling_request_id) WHERE accepted_at IS NOT NULL;

CREATE TABLE booking_reschedule_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES bookings(id),
  rescheduling_offer_id uuid NOT NULL UNIQUE REFERENCES rescheduling_offers(id),
  previous_date date NOT NULL,
  previous_time time,
  new_date date NOT NULL,
  new_time time,
  changed_by_user_id uuid NOT NULL REFERENCES users(id),
  changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE bookings ADD COLUMN scheduled_location text;

CREATE TABLE payment_methods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(80) NOT NULL UNIQUE,
  is_active boolean NOT NULL DEFAULT true
);
INSERT INTO payment_methods (name) VALUES ('Cash'), ('Simulated E-Wallet'), ('Simulated Online Payment');

CREATE TABLE payment_modes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(50) NOT NULL UNIQUE
);
INSERT INTO payment_modes (name) VALUES ('Direct to Provider'), ('Through System');

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES bookings(id),
  payment_method_id uuid NOT NULL REFERENCES payment_methods(id),
  payment_mode_id uuid NOT NULL REFERENCES payment_modes(id),
  status varchar(20) NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Paid','Failed','Refunded')),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  transaction_reference varchar(100) NOT NULL UNIQUE DEFAULT ('SIM-' || gen_random_uuid()),
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX booking_payments ON payments (booking_id, created_at);

CREATE TABLE payment_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payments(id),
  performed_by_user_id uuid REFERENCES users(id),
  previous_status varchar(20),
  new_status varchar(20) NOT NULL,
  event_type varchar(50) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE commission_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rate_percentage numeric(5,2) NOT NULL CHECK (rate_percentage BETWEEN 0 AND 100),
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_until timestamptz,
  created_by_user_id uuid REFERENCES users(id),
  CHECK (effective_until IS NULL OR effective_until >= effective_from)
);
CREATE UNIQUE INDEX one_current_commission ON commission_rates ((1)) WHERE effective_until IS NULL;
INSERT INTO commission_rates (rate_percentage) VALUES (0);

CREATE TABLE payment_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payments(id),
  allocation_type varchar(30) NOT NULL CHECK (allocation_type IN ('Provider Share','Platform Commission')),
  commission_rate_id uuid NOT NULL REFERENCES commission_rates(id),
  applied_rate_percentage numeric(5,2) NOT NULL CHECK (applied_rate_percentage BETWEEN 0 AND 100),
  amount numeric(12,2) NOT NULL CHECK (amount >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (payment_id, allocation_type)
);

CREATE TABLE feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL UNIQUE REFERENCES bookings(id),
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comments text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id uuid NOT NULL REFERENCES users(id),
  title varchar(150) NOT NULL,
  message text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_notifications ON notifications (recipient_user_id, created_at DESC, id);

COMMIT;
