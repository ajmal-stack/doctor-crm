export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.2"
  }
  public: {
    Tables: {
      appointment_events: {
        Row: {
          actor_id: string | null
          actor_role: string | null
          actor_type: string
          appointment_id: string
          appointment_version: number
          clinic_id: string
          created_at: string
          currency: string
          event_type: Database["public"]["Enums"]["appointment_event_type"]
          id: string
          mutation_idempotency_key: string | null
          new_appointment_date: string
          new_consultation_fee: number
          new_duration_minutes: number
          new_end_at: string
          new_patient_reschedule_count: number
          new_reschedule_count: number
          new_schedule_version: number
          new_start_at: string
          new_status: Database["public"]["Enums"]["appointment_status"]
          previous_appointment_date: string | null
          previous_consultation_fee: number | null
          previous_duration_minutes: number | null
          previous_end_at: string | null
          previous_patient_reschedule_count: number | null
          previous_reschedule_count: number | null
          previous_schedule_version: number | null
          previous_start_at: string | null
          previous_status:
            | Database["public"]["Enums"]["appointment_status"]
            | null
          reason_code:
            | Database["public"]["Enums"]["appointment_change_reason"]
            | null
          timezone: string
        }
        ComputedFields: never
        Insert: {
          actor_id?: string | null
          actor_role?: string | null
          actor_type: string
          appointment_id: string
          appointment_version: number
          clinic_id: string
          created_at?: string
          currency?: string
          event_type: Database["public"]["Enums"]["appointment_event_type"]
          id?: string
          mutation_idempotency_key?: string | null
          new_appointment_date: string
          new_consultation_fee: number
          new_duration_minutes: number
          new_end_at: string
          new_patient_reschedule_count: number
          new_reschedule_count: number
          new_schedule_version: number
          new_start_at: string
          new_status: Database["public"]["Enums"]["appointment_status"]
          previous_appointment_date?: string | null
          previous_consultation_fee?: number | null
          previous_duration_minutes?: number | null
          previous_end_at?: string | null
          previous_patient_reschedule_count?: number | null
          previous_reschedule_count?: number | null
          previous_schedule_version?: number | null
          previous_start_at?: string | null
          previous_status?:
            | Database["public"]["Enums"]["appointment_status"]
            | null
          reason_code?:
            | Database["public"]["Enums"]["appointment_change_reason"]
            | null
          timezone?: string
        }
        Update: {
          actor_id?: string | null
          actor_role?: string | null
          actor_type?: string
          appointment_id?: string
          appointment_version?: number
          clinic_id?: string
          created_at?: string
          currency?: string
          event_type?: Database["public"]["Enums"]["appointment_event_type"]
          id?: string
          mutation_idempotency_key?: string | null
          new_appointment_date?: string
          new_consultation_fee?: number
          new_duration_minutes?: number
          new_end_at?: string
          new_patient_reschedule_count?: number
          new_reschedule_count?: number
          new_schedule_version?: number
          new_start_at?: string
          new_status?: Database["public"]["Enums"]["appointment_status"]
          previous_appointment_date?: string | null
          previous_consultation_fee?: number | null
          previous_duration_minutes?: number | null
          previous_end_at?: string | null
          previous_patient_reschedule_count?: number | null
          previous_reschedule_count?: number | null
          previous_schedule_version?: number | null
          previous_start_at?: string | null
          previous_status?:
            | Database["public"]["Enums"]["appointment_status"]
            | null
          reason_code?:
            | Database["public"]["Enums"]["appointment_change_reason"]
            | null
          timezone?: string
        }
        Relationships: [
          {
            foreignKeyName: "appointment_events_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_events_appointment_fkey"
            columns: ["clinic_id", "appointment_id"]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["clinic_id", "id"]
          },
          {
            foreignKeyName: "appointment_events_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
        ]
      }
      appointments: {
        Row: {
          appointment_code: string
          appointment_date: string
          appointment_duration_minutes: number
          booking_actor_type: string
          booking_source: Database["public"]["Enums"]["appointment_booking_source"]
          cancellation_reason_code:
            | Database["public"]["Enums"]["appointment_change_reason"]
            | null
          cancelled_at: string | null
          cancelled_by: string | null
          cancelled_by_actor_type: string | null
          clinic_doctor_id: string
          clinic_id: string
          consultation_fee: number
          created_at: string
          created_by: string
          currency: string
          doctor_profile_id: string
          doctor_user_id: string
          end_at: string
          id: string
          idempotency_key: string
          last_reschedule_reason_code:
            | Database["public"]["Enums"]["appointment_change_reason"]
            | null
          last_rescheduled_at: string | null
          last_rescheduled_by: string | null
          last_rescheduled_by_actor_type: string | null
          online_patient_link_id: string | null
          patient_id: string
          patient_reschedule_count: number
          request_hash: string
          request_hash_version: number
          reschedule_count: number
          schedule_version: number
          start_at: string
          status: Database["public"]["Enums"]["appointment_status"]
          timezone: string
          updated_at: string
          updated_by: string | null
          version: number
        }
        ComputedFields: never
        Insert: {
          appointment_code: string
          appointment_date: string
          appointment_duration_minutes: number
          booking_actor_type?: string
          booking_source?: Database["public"]["Enums"]["appointment_booking_source"]
          cancellation_reason_code?:
            | Database["public"]["Enums"]["appointment_change_reason"]
            | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          cancelled_by_actor_type?: string | null
          clinic_doctor_id: string
          clinic_id: string
          consultation_fee: number
          created_at?: string
          created_by: string
          currency?: string
          doctor_profile_id: string
          doctor_user_id: string
          end_at: string
          id?: string
          idempotency_key: string
          last_reschedule_reason_code?:
            | Database["public"]["Enums"]["appointment_change_reason"]
            | null
          last_rescheduled_at?: string | null
          last_rescheduled_by?: string | null
          last_rescheduled_by_actor_type?: string | null
          online_patient_link_id?: string | null
          patient_id: string
          patient_reschedule_count?: number
          request_hash: string
          request_hash_version?: number
          reschedule_count?: number
          schedule_version: number
          start_at: string
          status?: Database["public"]["Enums"]["appointment_status"]
          timezone?: string
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Update: {
          appointment_code?: string
          appointment_date?: string
          appointment_duration_minutes?: number
          booking_actor_type?: string
          booking_source?: Database["public"]["Enums"]["appointment_booking_source"]
          cancellation_reason_code?:
            | Database["public"]["Enums"]["appointment_change_reason"]
            | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          cancelled_by_actor_type?: string | null
          clinic_doctor_id?: string
          clinic_id?: string
          consultation_fee?: number
          created_at?: string
          created_by?: string
          currency?: string
          doctor_profile_id?: string
          doctor_user_id?: string
          end_at?: string
          id?: string
          idempotency_key?: string
          last_reschedule_reason_code?:
            | Database["public"]["Enums"]["appointment_change_reason"]
            | null
          last_rescheduled_at?: string | null
          last_rescheduled_by?: string | null
          last_rescheduled_by_actor_type?: string | null
          online_patient_link_id?: string | null
          patient_id?: string
          patient_reschedule_count?: number
          request_hash?: string
          request_hash_version?: number
          reschedule_count?: number
          schedule_version?: number
          start_at?: string
          status?: Database["public"]["Enums"]["appointment_status"]
          timezone?: string
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "appointments_cancelled_by_fkey"
            columns: ["cancelled_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_clinic_doctor_fkey"
            columns: [
              "clinic_id",
              "clinic_doctor_id",
              "doctor_profile_id",
              "doctor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "clinic_doctors"
            referencedColumns: [
              "clinic_id",
              "id",
              "doctor_profile_id",
              "user_id",
            ]
          },
          {
            foreignKeyName: "appointments_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_last_rescheduled_by_fkey"
            columns: ["last_rescheduled_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_online_patient_link_fkey"
            columns: ["clinic_id", "online_patient_link_id"]
            isOneToOne: false
            referencedRelation: "patient_account_links"
            referencedColumns: ["clinic_id", "id"]
          },
          {
            foreignKeyName: "appointments_patient_fkey"
            columns: ["clinic_id", "patient_id"]
            isOneToOne: false
            referencedRelation: "patients"
            referencedColumns: ["clinic_id", "id"]
          },
          {
            foreignKeyName: "appointments_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_logs: {
        Row: {
          action: string
          actor_id: string | null
          clinic_id: string | null
          created_at: string
          entity_id: string | null
          entity_type: string
          id: string
          metadata: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          clinic_id?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type: string
          id?: string
          metadata?: NonNullable<Json>
        }
        Update: {
          action?: string
          actor_id?: string | null
          clinic_id?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type?: string
          id?: string
          metadata?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "audit_logs_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "audit_logs_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
        ]
      }
      clinic_doctors: {
        Row: {
          appointment_duration: number
          clinic_id: string
          clinic_member_id: string
          consultation_fee: number
          created_at: string
          doctor_profile_id: string
          id: string
          online_booking_enabled: boolean
          schedule_version: number
          status: Database["public"]["Enums"]["clinic_doctor_status"]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          appointment_duration?: number
          clinic_id: string
          clinic_member_id: string
          consultation_fee?: number
          created_at?: string
          doctor_profile_id: string
          id?: string
          online_booking_enabled?: boolean
          schedule_version?: number
          status?: Database["public"]["Enums"]["clinic_doctor_status"]
          updated_at?: string
          user_id: string
        }
        Update: {
          appointment_duration?: number
          clinic_id?: string
          clinic_member_id?: string
          consultation_fee?: number
          created_at?: string
          doctor_profile_id?: string
          id?: string
          online_booking_enabled?: boolean
          schedule_version?: number
          status?: Database["public"]["Enums"]["clinic_doctor_status"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "clinic_doctors_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinic_doctors_doctor_user_fkey"
            columns: ["doctor_profile_id", "user_id"]
            isOneToOne: false
            referencedRelation: "doctor_profiles"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "clinic_doctors_member_composite_fkey"
            columns: ["clinic_id", "user_id", "clinic_member_id"]
            isOneToOne: false
            referencedRelation: "clinic_members"
            referencedColumns: ["clinic_id", "user_id", "id"]
          },
        ]
      }
      clinic_invitations: {
        Row: {
          accepted_at: string | null
          accepted_by: string | null
          clinic_id: string
          created_at: string
          email: string
          expires_at: string
          id: string
          invited_by: string
          revoked_at: string | null
          revoked_by: string | null
          role: Database["public"]["Enums"]["clinic_role"]
          status: Database["public"]["Enums"]["invitation_status"]
          token_hash: string
        }
        ComputedFields: never
        Insert: {
          accepted_at?: string | null
          accepted_by?: string | null
          clinic_id: string
          created_at?: string
          email: string
          expires_at?: string
          id?: string
          invited_by?: string
          revoked_at?: string | null
          revoked_by?: string | null
          role: Database["public"]["Enums"]["clinic_role"]
          status?: Database["public"]["Enums"]["invitation_status"]
          token_hash: string
        }
        Update: {
          accepted_at?: string | null
          accepted_by?: string | null
          clinic_id?: string
          created_at?: string
          email?: string
          expires_at?: string
          id?: string
          invited_by?: string
          revoked_at?: string | null
          revoked_by?: string | null
          role?: Database["public"]["Enums"]["clinic_role"]
          status?: Database["public"]["Enums"]["invitation_status"]
          token_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "clinic_invitations_accepted_by_fkey"
            columns: ["accepted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinic_invitations_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinic_invitations_invited_by_fkey"
            columns: ["invited_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinic_invitations_revoked_by_fkey"
            columns: ["revoked_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      clinic_members: {
        Row: {
          clinic_id: string
          created_at: string
          id: string
          role: Database["public"]["Enums"]["clinic_role"]
          status: Database["public"]["Enums"]["clinic_member_status"]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          clinic_id: string
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["clinic_role"]
          status?: Database["public"]["Enums"]["clinic_member_status"]
          updated_at?: string
          user_id: string
        }
        Update: {
          clinic_id?: string
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["clinic_role"]
          status?: Database["public"]["Enums"]["clinic_member_status"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "clinic_members_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinic_members_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      clinic_queues: {
        Row: {
          clinic_doctor_id: string
          clinic_id: string
          config_version: number
          created_at: string
          created_by: string | null
          display_name: string
          doctor_profile_id: string
          doctor_user_id: string
          id: string
          is_accepting_checkins: boolean
          is_active: boolean
          ordering_policy: string
          queue_code: string
          room_label: string | null
          snapshot_version: number
          token_event_seq: number
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          clinic_doctor_id: string
          clinic_id: string
          config_version?: number
          created_at?: string
          created_by?: string | null
          display_name: string
          doctor_profile_id: string
          doctor_user_id: string
          id?: string
          is_accepting_checkins?: boolean
          is_active?: boolean
          ordering_policy?: string
          queue_code: string
          room_label?: string | null
          snapshot_version?: number
          token_event_seq?: number
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          clinic_doctor_id?: string
          clinic_id?: string
          config_version?: number
          created_at?: string
          created_by?: string | null
          display_name?: string
          doctor_profile_id?: string
          doctor_user_id?: string
          id?: string
          is_accepting_checkins?: boolean
          is_active?: boolean
          ordering_policy?: string
          queue_code?: string
          room_label?: string | null
          snapshot_version?: number
          token_event_seq?: number
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "clinic_queues_clinic_doctor_fkey"
            columns: [
              "clinic_id",
              "clinic_doctor_id",
              "doctor_profile_id",
              "doctor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "clinic_doctors"
            referencedColumns: [
              "clinic_id",
              "id",
              "doctor_profile_id",
              "user_id",
            ]
          },
          {
            foreignKeyName: "clinic_queues_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinic_queues_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinic_queues_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      clinic_settings: {
        Row: {
          allow_patient_self_cancellation: boolean
          allow_patient_self_rescheduling: boolean
          appointment_duration: number
          clinic_id: string
          currency: string
          logo_url: string | null
          max_patient_reschedules_per_appointment: number
          online_booking_enabled: boolean
          online_booking_max_active_per_user: number
          online_booking_max_days: number
          online_booking_min_lead_minutes: number
          online_booking_verification_mode: Database["public"]["Enums"]["online_verification_mode"]
          patient_cancellation_cutoff_minutes: number
          patient_reschedule_cutoff_minutes: number
          policy_version: number
          public_booking_contact_phone: string | null
          public_booking_display_address: string | null
          timezone: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          allow_patient_self_cancellation?: boolean
          allow_patient_self_rescheduling?: boolean
          appointment_duration?: number
          clinic_id: string
          currency?: string
          logo_url?: string | null
          max_patient_reschedules_per_appointment?: number
          online_booking_enabled?: boolean
          online_booking_max_active_per_user?: number
          online_booking_max_days?: number
          online_booking_min_lead_minutes?: number
          online_booking_verification_mode?: Database["public"]["Enums"]["online_verification_mode"]
          patient_cancellation_cutoff_minutes?: number
          patient_reschedule_cutoff_minutes?: number
          policy_version?: number
          public_booking_contact_phone?: string | null
          public_booking_display_address?: string | null
          timezone?: string
          updated_at?: string
        }
        Update: {
          allow_patient_self_cancellation?: boolean
          allow_patient_self_rescheduling?: boolean
          appointment_duration?: number
          clinic_id?: string
          currency?: string
          logo_url?: string | null
          max_patient_reschedules_per_appointment?: number
          online_booking_enabled?: boolean
          online_booking_max_active_per_user?: number
          online_booking_max_days?: number
          online_booking_min_lead_minutes?: number
          online_booking_verification_mode?: Database["public"]["Enums"]["online_verification_mode"]
          patient_cancellation_cutoff_minutes?: number
          patient_reschedule_cutoff_minutes?: number
          policy_version?: number
          public_booking_contact_phone?: string | null
          public_booking_display_address?: string | null
          timezone?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "clinic_settings_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: true
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
        ]
      }
      clinics: {
        Row: {
          address: string | null
          city: string | null
          created_at: string
          created_by: string
          email: string | null
          id: string
          name: string
          onboarding_idempotency_key: string | null
          onboarding_request_hash: string | null
          phone: string | null
          pincode: string | null
          slug: string
          state: string | null
          status: Database["public"]["Enums"]["clinic_status"]
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          address?: string | null
          city?: string | null
          created_at?: string
          created_by?: string
          email?: string | null
          id?: string
          name: string
          onboarding_idempotency_key?: string | null
          onboarding_request_hash?: string | null
          phone?: string | null
          pincode?: string | null
          slug: string
          state?: string | null
          status?: Database["public"]["Enums"]["clinic_status"]
          updated_at?: string
        }
        Update: {
          address?: string | null
          city?: string | null
          created_at?: string
          created_by?: string
          email?: string | null
          id?: string
          name?: string
          onboarding_idempotency_key?: string | null
          onboarding_request_hash?: string | null
          phone?: string | null
          pincode?: string | null
          slug?: string
          state?: string | null
          status?: Database["public"]["Enums"]["clinic_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "clinics_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      doctor_profiles: {
        Row: {
          bio: string | null
          created_at: string
          id: string
          professional_name: string
          qualifications: string
          registration_council: string | null
          registration_number: string | null
          specialization: string
          updated_at: string
          user_id: string
          years_of_experience: number | null
        }
        ComputedFields: never
        Insert: {
          bio?: string | null
          created_at?: string
          id?: string
          professional_name: string
          qualifications: string
          registration_council?: string | null
          registration_number?: string | null
          specialization: string
          updated_at?: string
          user_id: string
          years_of_experience?: number | null
        }
        Update: {
          bio?: string | null
          created_at?: string
          id?: string
          professional_name?: string
          qualifications?: string
          registration_council?: string | null
          registration_number?: string | null
          specialization?: string
          updated_at?: string
          user_id?: string
          years_of_experience?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "doctor_profiles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      doctor_schedule_exceptions: {
        Row: {
          clinic_doctor_id: string
          clinic_id: string
          created_at: string
          created_by: string
          effective_end_minute: number | null
          effective_start_minute: number | null
          end_time: string | null
          exception_date: string
          exception_type: Database["public"]["Enums"]["schedule_exception_type"]
          id: string
          reason_category: Database["public"]["Enums"]["schedule_exception_reason"]
          start_time: string | null
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          clinic_doctor_id: string
          clinic_id: string
          created_at?: string
          created_by: string
          effective_end_minute?: never
          effective_start_minute?: never
          end_time?: string | null
          exception_date: string
          exception_type: Database["public"]["Enums"]["schedule_exception_type"]
          id?: string
          reason_category: Database["public"]["Enums"]["schedule_exception_reason"]
          start_time?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          clinic_doctor_id?: string
          clinic_id?: string
          created_at?: string
          created_by?: string
          effective_end_minute?: never
          effective_start_minute?: never
          end_time?: string | null
          exception_date?: string
          exception_type?: Database["public"]["Enums"]["schedule_exception_type"]
          id?: string
          reason_category?: Database["public"]["Enums"]["schedule_exception_reason"]
          start_time?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "doctor_schedule_exceptions_clinic_doctor_fkey"
            columns: ["clinic_id", "clinic_doctor_id"]
            isOneToOne: false
            referencedRelation: "clinic_doctors"
            referencedColumns: ["clinic_id", "id"]
          },
          {
            foreignKeyName: "doctor_schedule_exceptions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "doctor_schedule_exceptions_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      doctor_weekly_availability: {
        Row: {
          clinic_doctor_id: string
          clinic_id: string
          created_at: string
          created_by: string
          day_of_week: number
          end_minute: number | null
          end_time: string
          id: string
          start_minute: number | null
          start_time: string
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          clinic_doctor_id: string
          clinic_id: string
          created_at?: string
          created_by: string
          day_of_week: number
          end_minute?: never
          end_time: string
          id?: string
          start_minute?: never
          start_time: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          clinic_doctor_id?: string
          clinic_id?: string
          created_at?: string
          created_by?: string
          day_of_week?: number
          end_minute?: never
          end_time?: string
          id?: string
          start_minute?: never
          start_time?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "doctor_weekly_availability_clinic_doctor_fkey"
            columns: ["clinic_id", "clinic_doctor_id"]
            isOneToOne: false
            referencedRelation: "clinic_doctors"
            referencedColumns: ["clinic_id", "id"]
          },
          {
            foreignKeyName: "doctor_weekly_availability_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "doctor_weekly_availability_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      patient_account_links: {
        Row: {
          clinic_id: string
          created_by: string
          id: string
          link_status: Database["public"]["Enums"]["patient_account_link_status"]
          linked_at: string
          patient_id: string
          privacy_acknowledged_at: string
          privacy_notice_version: string
          relationship_label: Database["public"]["Enums"]["patient_account_link_relation"]
          revoked_at: string | null
          updated_at: string
          user_id: string
          verification_method: Database["public"]["Enums"]["online_verification_mode"]
          verified_email: string
        }
        ComputedFields: never
        Insert: {
          clinic_id: string
          created_by: string
          id?: string
          link_status?: Database["public"]["Enums"]["patient_account_link_status"]
          linked_at?: string
          patient_id: string
          privacy_acknowledged_at?: string
          privacy_notice_version: string
          relationship_label?: Database["public"]["Enums"]["patient_account_link_relation"]
          revoked_at?: string | null
          updated_at?: string
          user_id: string
          verification_method?: Database["public"]["Enums"]["online_verification_mode"]
          verified_email: string
        }
        Update: {
          clinic_id?: string
          created_by?: string
          id?: string
          link_status?: Database["public"]["Enums"]["patient_account_link_status"]
          linked_at?: string
          patient_id?: string
          privacy_acknowledged_at?: string
          privacy_notice_version?: string
          relationship_label?: Database["public"]["Enums"]["patient_account_link_relation"]
          revoked_at?: string | null
          updated_at?: string
          user_id?: string
          verification_method?: Database["public"]["Enums"]["online_verification_mode"]
          verified_email?: string
        }
        Relationships: [
          {
            foreignKeyName: "patient_account_links_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patient_account_links_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patient_account_links_patient_fkey"
            columns: ["clinic_id", "patient_id"]
            isOneToOne: true
            referencedRelation: "patients"
            referencedColumns: ["clinic_id", "id"]
          },
          {
            foreignKeyName: "patient_account_links_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      patient_visits: {
        Row: {
          amendment_count: number
          appointment_id: string
          blood_group: Database["public"]["Enums"]["patient_blood_group"] | null
          chief_complaints: string | null
          clinic_doctor_id: string
          clinic_id: string
          clinical_assessment: string | null
          clinical_examination: string | null
          confirmed_allergies: string | null
          confirmed_medical_history: string | null
          created_at: string
          created_by: string
          doctor_profile_id: string
          doctor_user_id: string
          finalized_at: string | null
          finalized_by: string | null
          finalizing_doctor_name_snapshot: string | null
          finalizing_doctor_qualifications_snapshot: string | null
          finalizing_doctor_reg_council_snapshot: string | null
          finalizing_doctor_reg_number_snapshot: string | null
          finalizing_doctor_reg_verified: boolean
          finalizing_doctor_specialization_snapshot: string | null
          follow_up_instructions: string | null
          history_of_present_illness: string | null
          id: string
          last_amended_at: string | null
          last_amended_by: string | null
          patient_id: string
          recommended_follow_up_date: string | null
          reported_allergies: string | null
          reported_medical_history: string | null
          started_at: string
          status: Database["public"]["Enums"]["visit_status"]
          timezone: string
          treatment_plan: string | null
          updated_at: string
          updated_by: string | null
          version: number
          visit_code: string
          visit_date: string
        }
        ComputedFields: never
        Insert: {
          amendment_count?: number
          appointment_id: string
          blood_group?:
            | Database["public"]["Enums"]["patient_blood_group"]
            | null
          chief_complaints?: string | null
          clinic_doctor_id: string
          clinic_id: string
          clinical_assessment?: string | null
          clinical_examination?: string | null
          confirmed_allergies?: string | null
          confirmed_medical_history?: string | null
          created_at?: string
          created_by: string
          doctor_profile_id: string
          doctor_user_id: string
          finalized_at?: string | null
          finalized_by?: string | null
          finalizing_doctor_name_snapshot?: string | null
          finalizing_doctor_qualifications_snapshot?: string | null
          finalizing_doctor_reg_council_snapshot?: string | null
          finalizing_doctor_reg_number_snapshot?: string | null
          finalizing_doctor_reg_verified?: boolean
          finalizing_doctor_specialization_snapshot?: string | null
          follow_up_instructions?: string | null
          history_of_present_illness?: string | null
          id?: string
          last_amended_at?: string | null
          last_amended_by?: string | null
          patient_id: string
          recommended_follow_up_date?: string | null
          reported_allergies?: string | null
          reported_medical_history?: string | null
          started_at?: string
          status?: Database["public"]["Enums"]["visit_status"]
          timezone?: string
          treatment_plan?: string | null
          updated_at?: string
          updated_by?: string | null
          version?: number
          visit_code: string
          visit_date: string
        }
        Update: {
          amendment_count?: number
          appointment_id?: string
          blood_group?:
            | Database["public"]["Enums"]["patient_blood_group"]
            | null
          chief_complaints?: string | null
          clinic_doctor_id?: string
          clinic_id?: string
          clinical_assessment?: string | null
          clinical_examination?: string | null
          confirmed_allergies?: string | null
          confirmed_medical_history?: string | null
          created_at?: string
          created_by?: string
          doctor_profile_id?: string
          doctor_user_id?: string
          finalized_at?: string | null
          finalized_by?: string | null
          finalizing_doctor_name_snapshot?: string | null
          finalizing_doctor_qualifications_snapshot?: string | null
          finalizing_doctor_reg_council_snapshot?: string | null
          finalizing_doctor_reg_number_snapshot?: string | null
          finalizing_doctor_reg_verified?: boolean
          finalizing_doctor_specialization_snapshot?: string | null
          follow_up_instructions?: string | null
          history_of_present_illness?: string | null
          id?: string
          last_amended_at?: string | null
          last_amended_by?: string | null
          patient_id?: string
          recommended_follow_up_date?: string | null
          reported_allergies?: string | null
          reported_medical_history?: string | null
          started_at?: string
          status?: Database["public"]["Enums"]["visit_status"]
          timezone?: string
          treatment_plan?: string | null
          updated_at?: string
          updated_by?: string | null
          version?: number
          visit_code?: string
          visit_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "patient_visits_appointment_composite_fkey"
            columns: [
              "clinic_id",
              "appointment_id",
              "patient_id",
              "clinic_doctor_id",
              "doctor_profile_id",
              "doctor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: [
              "clinic_id",
              "id",
              "patient_id",
              "clinic_doctor_id",
              "doctor_profile_id",
              "doctor_user_id",
            ]
          },
          {
            foreignKeyName: "patient_visits_clinic_doctor_fkey"
            columns: [
              "clinic_id",
              "clinic_doctor_id",
              "doctor_profile_id",
              "doctor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "clinic_doctors"
            referencedColumns: [
              "clinic_id",
              "id",
              "doctor_profile_id",
              "user_id",
            ]
          },
          {
            foreignKeyName: "patient_visits_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patient_visits_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patient_visits_finalized_by_fkey"
            columns: ["finalized_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patient_visits_last_amended_by_fkey"
            columns: ["last_amended_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patient_visits_patient_fkey"
            columns: ["clinic_id", "patient_id"]
            isOneToOne: false
            referencedRelation: "patients"
            referencedColumns: ["clinic_id", "id"]
          },
          {
            foreignKeyName: "patient_visits_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      patients: {
        Row: {
          address: string | null
          approximate_birth_year: number | null
          archived_at: string | null
          archived_by: string | null
          clinic_id: string
          created_at: string
          created_by: string
          date_of_birth: string | null
          email: string | null
          emergency_contact_name: string | null
          emergency_contact_phone: string | null
          emergency_contact_relation:
            | Database["public"]["Enums"]["patient_contact_relation"]
            | null
          full_name: string
          gender: Database["public"]["Enums"]["patient_gender"] | null
          id: string
          patient_code: string
          phone: string | null
          registration_idempotency_key: string | null
          registration_request_hash: string | null
          status: Database["public"]["Enums"]["patient_status"]
          updated_at: string
          updated_by: string | null
          version: number
        }
        ComputedFields: never
        Insert: {
          address?: string | null
          approximate_birth_year?: number | null
          archived_at?: string | null
          archived_by?: string | null
          clinic_id: string
          created_at?: string
          created_by: string
          date_of_birth?: string | null
          email?: string | null
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          emergency_contact_relation?:
            | Database["public"]["Enums"]["patient_contact_relation"]
            | null
          full_name: string
          gender?: Database["public"]["Enums"]["patient_gender"] | null
          id?: string
          patient_code: string
          phone?: string | null
          registration_idempotency_key?: string | null
          registration_request_hash?: string | null
          status?: Database["public"]["Enums"]["patient_status"]
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Update: {
          address?: string | null
          approximate_birth_year?: number | null
          archived_at?: string | null
          archived_by?: string | null
          clinic_id?: string
          created_at?: string
          created_by?: string
          date_of_birth?: string | null
          email?: string | null
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          emergency_contact_relation?:
            | Database["public"]["Enums"]["patient_contact_relation"]
            | null
          full_name?: string
          gender?: Database["public"]["Enums"]["patient_gender"] | null
          id?: string
          patient_code?: string
          phone?: string | null
          registration_idempotency_key?: string | null
          registration_request_hash?: string | null
          status?: Database["public"]["Enums"]["patient_status"]
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "patients_archived_by_fkey"
            columns: ["archived_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patients_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patients_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "patients_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_admins: {
        Row: {
          created_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "platform_admins_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      prescription_items: {
        Row: {
          clinic_id: string
          created_at: string
          dosage: string
          duration_days: number | null
          duration_text: string
          frequency: string
          id: string
          medicine_name: string
          prescription_id: string
          quantity_text: string | null
          route: string
          sort_order: number
          special_instructions: string | null
          strength: string | null
        }
        ComputedFields: never
        Insert: {
          clinic_id: string
          created_at?: string
          dosage: string
          duration_days?: number | null
          duration_text: string
          frequency: string
          id?: string
          medicine_name: string
          prescription_id: string
          quantity_text?: string | null
          route: string
          sort_order: number
          special_instructions?: string | null
          strength?: string | null
        }
        Update: {
          clinic_id?: string
          created_at?: string
          dosage?: string
          duration_days?: number | null
          duration_text?: string
          frequency?: string
          id?: string
          medicine_name?: string
          prescription_id?: string
          quantity_text?: string | null
          route?: string
          sort_order?: number
          special_instructions?: string | null
          strength?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "prescription_items_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "prescription_items_rx_fkey"
            columns: ["clinic_id", "prescription_id"]
            isOneToOne: false
            referencedRelation: "visit_prescriptions"
            referencedColumns: ["clinic_id", "id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          full_name: string
          id: string
          phone: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          created_at?: string
          full_name?: string
          id: string
          phone?: string | null
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          full_name?: string
          id?: string
          phone?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      queue_events: {
        Row: {
          actor_id: string | null
          actor_role: string | null
          authority_epoch: number
          clinic_id: string
          created_at: string
          event_type: Database["public"]["Enums"]["queue_event_type"]
          id: string
          mutation_idempotency_key: string
          new_effective_waiting_at: string
          new_priority_tier: number
          new_status: Database["public"]["Enums"]["queue_token_status"]
          origin_device_id: string | null
          previous_effective_waiting_at: string | null
          previous_priority_tier: number | null
          previous_status:
            | Database["public"]["Enums"]["queue_token_status"]
            | null
          priority_reason:
            | Database["public"]["Enums"]["queue_priority_reason"]
            | null
          queue_date: string
          queue_id: string
          queue_seq: number
          queue_snapshot_version: number
          queue_token_id: string
          token_display: string
          token_number: number
          token_version: number
        }
        ComputedFields: never
        Insert: {
          actor_id?: string | null
          actor_role?: string | null
          authority_epoch?: number
          clinic_id: string
          created_at?: string
          event_type: Database["public"]["Enums"]["queue_event_type"]
          id?: string
          mutation_idempotency_key: string
          new_effective_waiting_at: string
          new_priority_tier: number
          new_status: Database["public"]["Enums"]["queue_token_status"]
          origin_device_id?: string | null
          previous_effective_waiting_at?: string | null
          previous_priority_tier?: number | null
          previous_status?:
            | Database["public"]["Enums"]["queue_token_status"]
            | null
          priority_reason?:
            | Database["public"]["Enums"]["queue_priority_reason"]
            | null
          queue_date: string
          queue_id: string
          queue_seq: number
          queue_snapshot_version: number
          queue_token_id: string
          token_display: string
          token_number: number
          token_version: number
        }
        Update: {
          actor_id?: string | null
          actor_role?: string | null
          authority_epoch?: number
          clinic_id?: string
          created_at?: string
          event_type?: Database["public"]["Enums"]["queue_event_type"]
          id?: string
          mutation_idempotency_key?: string
          new_effective_waiting_at?: string
          new_priority_tier?: number
          new_status?: Database["public"]["Enums"]["queue_token_status"]
          origin_device_id?: string | null
          previous_effective_waiting_at?: string | null
          previous_priority_tier?: number | null
          previous_status?:
            | Database["public"]["Enums"]["queue_token_status"]
            | null
          priority_reason?:
            | Database["public"]["Enums"]["queue_priority_reason"]
            | null
          queue_date?: string
          queue_id?: string
          queue_seq?: number
          queue_snapshot_version?: number
          queue_token_id?: string
          token_display?: string
          token_number?: number
          token_version?: number
        }
        Relationships: [
          {
            foreignKeyName: "queue_events_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "queue_events_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "queue_events_queue_fkey"
            columns: ["clinic_id", "queue_id"]
            isOneToOne: false
            referencedRelation: "clinic_queues"
            referencedColumns: ["clinic_id", "id"]
          },
          {
            foreignKeyName: "queue_events_token_fkey"
            columns: ["clinic_id", "queue_id", "queue_token_id"]
            isOneToOne: false
            referencedRelation: "queue_tokens"
            referencedColumns: ["clinic_id", "queue_id", "id"]
          },
        ]
      }
      queue_tokens: {
        Row: {
          appointment_id: string
          authority_epoch: number
          called_at: string | null
          called_by: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          checked_in_at: string
          checked_in_by: string
          client_reference_id: string | null
          clinic_doctor_id: string
          clinic_id: string
          completed_at: string | null
          consultation_started_at: string | null
          created_at: string
          doctor_profile_id: string
          doctor_user_id: string
          effective_waiting_at: string
          id: string
          no_show_at: string | null
          no_show_by: string | null
          origin_device_id: string | null
          patient_id: string
          priority_adjusted_at: string | null
          priority_adjusted_by: string | null
          priority_reason:
            | Database["public"]["Enums"]["queue_priority_reason"]
            | null
          priority_tier: number
          queue_date: string
          queue_id: string
          requeued_at: string | null
          requeued_by: string | null
          skipped_at: string | null
          skipped_by: string | null
          status: Database["public"]["Enums"]["queue_token_status"]
          timezone: string
          token_display: string
          token_namespace: string
          token_number: number
          token_scope_key: string
          updated_at: string
          updated_by: string | null
          version: number
          visit_id: string | null
        }
        ComputedFields: never
        Insert: {
          appointment_id: string
          authority_epoch?: number
          called_at?: string | null
          called_by?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          checked_in_at?: string
          checked_in_by: string
          client_reference_id?: string | null
          clinic_doctor_id: string
          clinic_id: string
          completed_at?: string | null
          consultation_started_at?: string | null
          created_at?: string
          doctor_profile_id: string
          doctor_user_id: string
          effective_waiting_at?: string
          id?: string
          no_show_at?: string | null
          no_show_by?: string | null
          origin_device_id?: string | null
          patient_id: string
          priority_adjusted_at?: string | null
          priority_adjusted_by?: string | null
          priority_reason?:
            | Database["public"]["Enums"]["queue_priority_reason"]
            | null
          priority_tier?: number
          queue_date: string
          queue_id: string
          requeued_at?: string | null
          requeued_by?: string | null
          skipped_at?: string | null
          skipped_by?: string | null
          status?: Database["public"]["Enums"]["queue_token_status"]
          timezone?: string
          token_display: string
          token_namespace?: string
          token_number: number
          token_scope_key?: string
          updated_at?: string
          updated_by?: string | null
          version?: number
          visit_id?: string | null
        }
        Update: {
          appointment_id?: string
          authority_epoch?: number
          called_at?: string | null
          called_by?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          checked_in_at?: string
          checked_in_by?: string
          client_reference_id?: string | null
          clinic_doctor_id?: string
          clinic_id?: string
          completed_at?: string | null
          consultation_started_at?: string | null
          created_at?: string
          doctor_profile_id?: string
          doctor_user_id?: string
          effective_waiting_at?: string
          id?: string
          no_show_at?: string | null
          no_show_by?: string | null
          origin_device_id?: string | null
          patient_id?: string
          priority_adjusted_at?: string | null
          priority_adjusted_by?: string | null
          priority_reason?:
            | Database["public"]["Enums"]["queue_priority_reason"]
            | null
          priority_tier?: number
          queue_date?: string
          queue_id?: string
          requeued_at?: string | null
          requeued_by?: string | null
          skipped_at?: string | null
          skipped_by?: string | null
          status?: Database["public"]["Enums"]["queue_token_status"]
          timezone?: string
          token_display?: string
          token_namespace?: string
          token_number?: number
          token_scope_key?: string
          updated_at?: string
          updated_by?: string | null
          version?: number
          visit_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "queue_tokens_appointment_fkey"
            columns: [
              "clinic_id",
              "appointment_id",
              "patient_id",
              "clinic_doctor_id",
              "doctor_profile_id",
              "doctor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: [
              "clinic_id",
              "id",
              "patient_id",
              "clinic_doctor_id",
              "doctor_profile_id",
              "doctor_user_id",
            ]
          },
          {
            foreignKeyName: "queue_tokens_called_by_fkey"
            columns: ["called_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "queue_tokens_cancelled_by_fkey"
            columns: ["cancelled_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "queue_tokens_checked_in_by_fkey"
            columns: ["checked_in_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "queue_tokens_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "queue_tokens_no_show_by_fkey"
            columns: ["no_show_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "queue_tokens_priority_adjusted_by_fkey"
            columns: ["priority_adjusted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "queue_tokens_queue_fkey"
            columns: [
              "clinic_id",
              "queue_id",
              "clinic_doctor_id",
              "doctor_profile_id",
              "doctor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "clinic_queues"
            referencedColumns: [
              "clinic_id",
              "id",
              "clinic_doctor_id",
              "doctor_profile_id",
              "doctor_user_id",
            ]
          },
          {
            foreignKeyName: "queue_tokens_requeued_by_fkey"
            columns: ["requeued_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "queue_tokens_skipped_by_fkey"
            columns: ["skipped_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "queue_tokens_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "queue_tokens_visit_composite_fkey"
            columns: [
              "clinic_id",
              "visit_id",
              "appointment_id",
              "patient_id",
              "clinic_doctor_id",
              "doctor_profile_id",
              "doctor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: [
              "clinic_id",
              "id",
              "appointment_id",
              "patient_id",
              "clinic_doctor_id",
              "doctor_profile_id",
              "doctor_user_id",
            ]
          },
        ]
      }
      visit_amendments: {
        Row: {
          amended_at: string
          amended_by: string | null
          amended_by_clinic_doctor_id: string
          amended_by_doctor_profile_id: string
          amended_by_doctor_user_id: string
          amended_by_name_snapshot: string
          amendment_number: number
          amendment_text: string
          clinic_id: string
          correction_type: string
          created_at: string
          id: string
          new_prescription_id: string | null
          reason_text: string
          target_section: string
          visit_id: string
        }
        ComputedFields: never
        Insert: {
          amended_at?: string
          amended_by?: string | null
          amended_by_clinic_doctor_id: string
          amended_by_doctor_profile_id: string
          amended_by_doctor_user_id: string
          amended_by_name_snapshot: string
          amendment_number: number
          amendment_text: string
          clinic_id: string
          correction_type: string
          created_at?: string
          id?: string
          new_prescription_id?: string | null
          reason_text: string
          target_section: string
          visit_id: string
        }
        Update: {
          amended_at?: string
          amended_by?: string | null
          amended_by_clinic_doctor_id?: string
          amended_by_doctor_profile_id?: string
          amended_by_doctor_user_id?: string
          amended_by_name_snapshot?: string
          amendment_number?: number
          amendment_text?: string
          clinic_id?: string
          correction_type?: string
          created_at?: string
          id?: string
          new_prescription_id?: string | null
          reason_text?: string
          target_section?: string
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "visit_amendments_amended_by_fkey"
            columns: ["amended_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_amendments_clinic_doctor_fkey"
            columns: [
              "clinic_id",
              "amended_by_clinic_doctor_id",
              "amended_by_doctor_profile_id",
              "amended_by_doctor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "clinic_doctors"
            referencedColumns: [
              "clinic_id",
              "id",
              "doctor_profile_id",
              "user_id",
            ]
          },
          {
            foreignKeyName: "visit_amendments_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_amendments_new_rx_fkey"
            columns: ["clinic_id", "visit_id", "new_prescription_id"]
            isOneToOne: false
            referencedRelation: "visit_prescriptions"
            referencedColumns: ["clinic_id", "visit_id", "id"]
          },
          {
            foreignKeyName: "visit_amendments_original_treating_doctor_fkey"
            columns: [
              "clinic_id",
              "visit_id",
              "amended_by_clinic_doctor_id",
              "amended_by_doctor_profile_id",
              "amended_by_doctor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: [
              "clinic_id",
              "id",
              "clinic_doctor_id",
              "doctor_profile_id",
              "doctor_user_id",
            ]
          },
          {
            foreignKeyName: "visit_amendments_visit_fkey"
            columns: ["clinic_id", "visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["clinic_id", "id"]
          },
        ]
      }
      visit_diagnoses: {
        Row: {
          certainty: Database["public"]["Enums"]["diagnosis_certainty"]
          clinic_id: string
          clinical_notes: string | null
          coding_system: string | null
          created_at: string
          created_by: string | null
          diagnosis_code: string | null
          diagnosis_text: string
          diagnosis_type: Database["public"]["Enums"]["diagnosis_type"]
          id: string
          sort_order: number
          updated_at: string
          visit_id: string
        }
        ComputedFields: never
        Insert: {
          certainty?: Database["public"]["Enums"]["diagnosis_certainty"]
          clinic_id: string
          clinical_notes?: string | null
          coding_system?: string | null
          created_at?: string
          created_by?: string | null
          diagnosis_code?: string | null
          diagnosis_text: string
          diagnosis_type: Database["public"]["Enums"]["diagnosis_type"]
          id?: string
          sort_order?: number
          updated_at?: string
          visit_id: string
        }
        Update: {
          certainty?: Database["public"]["Enums"]["diagnosis_certainty"]
          clinic_id?: string
          clinical_notes?: string | null
          coding_system?: string | null
          created_at?: string
          created_by?: string | null
          diagnosis_code?: string | null
          diagnosis_text?: string
          diagnosis_type?: Database["public"]["Enums"]["diagnosis_type"]
          id?: string
          sort_order?: number
          updated_at?: string
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "visit_diagnoses_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_diagnoses_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_diagnoses_visit_fkey"
            columns: ["clinic_id", "visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["clinic_id", "id"]
          },
        ]
      }
      visit_investigations: {
        Row: {
          category: Database["public"]["Enums"]["investigation_category"]
          clinic_id: string
          clinical_indication: string | null
          created_at: string
          created_by: string | null
          id: string
          sort_order: number
          special_instructions: string | null
          test_name: string
          urgency: Database["public"]["Enums"]["investigation_urgency"]
          visit_id: string
        }
        ComputedFields: never
        Insert: {
          category: Database["public"]["Enums"]["investigation_category"]
          clinic_id: string
          clinical_indication?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          sort_order: number
          special_instructions?: string | null
          test_name: string
          urgency?: Database["public"]["Enums"]["investigation_urgency"]
          visit_id: string
        }
        Update: {
          category?: Database["public"]["Enums"]["investigation_category"]
          clinic_id?: string
          clinical_indication?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          sort_order?: number
          special_instructions?: string | null
          test_name?: string
          urgency?: Database["public"]["Enums"]["investigation_urgency"]
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "visit_investigations_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_investigations_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_investigations_visit_fkey"
            columns: ["clinic_id", "visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["clinic_id", "id"]
          },
        ]
      }
      visit_prescriptions: {
        Row: {
          clinic_address_snapshot: string | null
          clinic_doctor_id: string
          clinic_id: string
          clinic_name_snapshot: string | null
          clinic_phone_snapshot: string | null
          created_at: string
          created_by: string | null
          doctor_profile_id: string
          doctor_user_id: string
          general_instructions: string | null
          id: string
          issued_at: string | null
          issued_by: string | null
          patient_id: string
          prescriber_name_snapshot: string | null
          prescriber_qualifications_snapshot: string | null
          prescriber_reg_council_snapshot: string | null
          prescriber_reg_number_snapshot: string | null
          prescriber_reg_verified: boolean
          prescriber_specialization_snapshot: string | null
          prescription_code: string | null
          status: Database["public"]["Enums"]["prescription_status"]
          superseded_at: string | null
          superseded_by: string | null
          superseded_reason: string | null
          supersedes_prescription_id: string | null
          updated_at: string
          visit_id: string
        }
        ComputedFields: never
        Insert: {
          clinic_address_snapshot?: string | null
          clinic_doctor_id: string
          clinic_id: string
          clinic_name_snapshot?: string | null
          clinic_phone_snapshot?: string | null
          created_at?: string
          created_by?: string | null
          doctor_profile_id: string
          doctor_user_id: string
          general_instructions?: string | null
          id?: string
          issued_at?: string | null
          issued_by?: string | null
          patient_id: string
          prescriber_name_snapshot?: string | null
          prescriber_qualifications_snapshot?: string | null
          prescriber_reg_council_snapshot?: string | null
          prescriber_reg_number_snapshot?: string | null
          prescriber_reg_verified?: boolean
          prescriber_specialization_snapshot?: string | null
          prescription_code?: string | null
          status?: Database["public"]["Enums"]["prescription_status"]
          superseded_at?: string | null
          superseded_by?: string | null
          superseded_reason?: string | null
          supersedes_prescription_id?: string | null
          updated_at?: string
          visit_id: string
        }
        Update: {
          clinic_address_snapshot?: string | null
          clinic_doctor_id?: string
          clinic_id?: string
          clinic_name_snapshot?: string | null
          clinic_phone_snapshot?: string | null
          created_at?: string
          created_by?: string | null
          doctor_profile_id?: string
          doctor_user_id?: string
          general_instructions?: string | null
          id?: string
          issued_at?: string | null
          issued_by?: string | null
          patient_id?: string
          prescriber_name_snapshot?: string | null
          prescriber_qualifications_snapshot?: string | null
          prescriber_reg_council_snapshot?: string | null
          prescriber_reg_number_snapshot?: string | null
          prescriber_reg_verified?: boolean
          prescriber_specialization_snapshot?: string | null
          prescription_code?: string | null
          status?: Database["public"]["Enums"]["prescription_status"]
          superseded_at?: string | null
          superseded_by?: string | null
          superseded_reason?: string | null
          supersedes_prescription_id?: string | null
          updated_at?: string
          visit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "visit_prescriptions_clinic_doctor_fkey"
            columns: [
              "clinic_id",
              "clinic_doctor_id",
              "doctor_profile_id",
              "doctor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "clinic_doctors"
            referencedColumns: [
              "clinic_id",
              "id",
              "doctor_profile_id",
              "user_id",
            ]
          },
          {
            foreignKeyName: "visit_prescriptions_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_prescriptions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_prescriptions_issued_by_fkey"
            columns: ["issued_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_prescriptions_patient_fkey"
            columns: ["clinic_id", "patient_id"]
            isOneToOne: false
            referencedRelation: "patients"
            referencedColumns: ["clinic_id", "id"]
          },
          {
            foreignKeyName: "visit_prescriptions_superseded_by_fkey"
            columns: ["superseded_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_prescriptions_supersedes_composite_fkey"
            columns: [
              "clinic_id",
              "visit_id",
              "patient_id",
              "supersedes_prescription_id",
            ]
            isOneToOne: false
            referencedRelation: "visit_prescriptions"
            referencedColumns: ["clinic_id", "visit_id", "patient_id", "id"]
          },
          {
            foreignKeyName: "visit_prescriptions_visit_composite_fkey"
            columns: [
              "clinic_id",
              "visit_id",
              "patient_id",
              "clinic_doctor_id",
              "doctor_profile_id",
              "doctor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: [
              "clinic_id",
              "id",
              "patient_id",
              "clinic_doctor_id",
              "doctor_profile_id",
              "doctor_user_id",
            ]
          },
        ]
      }
      visit_vitals: {
        Row: {
          bmi_kg_m2: number | null
          bp_diastolic_mmhg: number | null
          bp_systolic_mmhg: number | null
          clinic_id: string
          created_at: string
          height_cm: number | null
          id: string
          is_voided: boolean
          notes: string | null
          pulse_bpm: number | null
          recorded_at: string
          recorded_by: string | null
          respiratory_rate: number | null
          spo2_pct: number | null
          temperature_c: number | null
          visit_id: string
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
          weight_kg: number | null
        }
        ComputedFields: never
        Insert: {
          bmi_kg_m2?: number | null
          bp_diastolic_mmhg?: number | null
          bp_systolic_mmhg?: number | null
          clinic_id: string
          created_at?: string
          height_cm?: number | null
          id?: string
          is_voided?: boolean
          notes?: string | null
          pulse_bpm?: number | null
          recorded_at?: string
          recorded_by?: string | null
          respiratory_rate?: number | null
          spo2_pct?: number | null
          temperature_c?: number | null
          visit_id: string
          void_reason?: string | null
          voided_at?: string | null
          voided_by?: string | null
          weight_kg?: number | null
        }
        Update: {
          bmi_kg_m2?: number | null
          bp_diastolic_mmhg?: number | null
          bp_systolic_mmhg?: number | null
          clinic_id?: string
          created_at?: string
          height_cm?: number | null
          id?: string
          is_voided?: boolean
          notes?: string | null
          pulse_bpm?: number | null
          recorded_at?: string
          recorded_by?: string | null
          respiratory_rate?: number | null
          spo2_pct?: number | null
          temperature_c?: number | null
          visit_id?: string
          void_reason?: string | null
          voided_at?: string | null
          voided_by?: string | null
          weight_kg?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "visit_vitals_clinic_id_fkey"
            columns: ["clinic_id"]
            isOneToOne: false
            referencedRelation: "clinics"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_vitals_recorded_by_fkey"
            columns: ["recorded_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "visit_vitals_visit_fkey"
            columns: ["clinic_id", "visit_id"]
            isOneToOne: false
            referencedRelation: "patient_visits"
            referencedColumns: ["clinic_id", "id"]
          },
          {
            foreignKeyName: "visit_vitals_voided_by_fkey"
            columns: ["voided_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      accept_clinic_invitation: {
        Args: { p_token_hash: string }
        Returns: Json
      }
      amend_finalized_visit: {
        Args: {
          p_amendment_text: string
          p_clinic_id: string
          p_correction_type: string
          p_expected_visit_version: number
          p_idempotency_key: string
          p_reason_text: string
          p_replacement_general_instructions?: string
          p_replacement_items?: Json
          p_target_section: string
          p_visit_id: string
        }
        Returns: Json
      }
      associate_doctor_with_clinic: {
        Args: {
          p_appointment_duration?: number
          p_clinic_id: string
          p_clinic_member_id: string
          p_consultation_fee?: number
          p_online_booking_enabled?: boolean
        }
        Returns: Json
      }
      cancel_appointment: {
        Args: {
          p_appointment_id: string
          p_clinic_id: string
          p_expected_version: number
          p_idempotency_key: string
          p_reason_code: Database["public"]["Enums"]["appointment_change_reason"]
        }
        Returns: Json
      }
      cancel_my_online_appointment: {
        Args: {
          p_appointment_id: string
          p_clinic_id: string
          p_expected_version: number
          p_idempotency_key: string
          p_reason_code: Database["public"]["Enums"]["appointment_change_reason"]
        }
        Returns: Json
      }
      check_clinic_slug_available: {
        Args: { p_slug: string }
        Returns: boolean
      }
      check_in_appointment: {
        Args: {
          p_appointment_id: string
          p_client_reference_id?: string
          p_clinic_id: string
          p_expected_appointment_version: number
          p_idempotency_key: string
          p_origin_device_id?: string
        }
        Returns: Json
      }
      check_patient_duplicates: {
        Args: {
          p_clinic_id: string
          p_date_of_birth?: string
          p_full_name?: string
          p_patient_code?: string
          p_phone?: string
        }
        Returns: {
          approximate_birth_year: number
          can_open_record: boolean
          date_of_birth: string
          full_name: string
          match_reasons: string[]
          patient_code: string
          patient_id: string
          phone: string
          status: Database["public"]["Enums"]["patient_status"]
        }[]
      }
      close_stale_queue_tokens: {
        Args: {
          p_batch_limit?: number
          p_clinic_id: string
          p_idempotency_key?: string
          p_queue_id?: string
        }
        Returns: Json
      }
      create_appointment: {
        Args: {
          p_booking_source?: Database["public"]["Enums"]["appointment_booking_source"]
          p_clinic_doctor_id: string
          p_clinic_id: string
          p_expected_consultation_fee: number
          p_expected_schedule_version: number
          p_idempotency_key: string
          p_patient_id: string
          p_start_at: string
        }
        Returns: Json
      }
      create_clinic_invitation: {
        Args: {
          p_clinic_id: string
          p_email: string
          p_expires_in_hours?: number
          p_role: Database["public"]["Enums"]["clinic_role"]
          p_token_hash: string
        }
        Returns: Json
      }
      create_clinic_with_owner: {
        Args: {
          p_address?: string
          p_appointment_duration?: number
          p_city?: string
          p_currency?: string
          p_email?: string
          p_idempotency_key?: string
          p_name: string
          p_online_booking_enabled?: boolean
          p_phone?: string
          p_pincode?: string
          p_require_no_existing_clinic?: boolean
          p_slug: string
          p_state?: string
          p_timezone?: string
        }
        Returns: Json
      }
      create_doctor_profile: {
        Args: {
          p_bio?: string
          p_professional_name: string
          p_qualifications: string
          p_registration_council?: string
          p_registration_number?: string
          p_specialization: string
          p_years_of_experience?: number
        }
        Returns: Json
      }
      create_online_appointment: {
        Args: {
          p_clinic_doctor_id: string
          p_clinic_id: string
          p_expected_consultation_fee: number
          p_expected_schedule_version: number
          p_idempotency_key: string
          p_new_patient?: Json
          p_patient_id?: string
          p_privacy_acknowledged?: boolean
          p_privacy_notice_version?: string
          p_start_at: string
        }
        Returns: Json
      }
      create_patient: {
        Args: {
          p_address?: string
          p_approximate_birth_year?: number
          p_clinic_id: string
          p_date_of_birth?: string
          p_email?: string
          p_emergency_contact_name?: string
          p_emergency_contact_phone?: string
          p_emergency_contact_relation?: Database["public"]["Enums"]["patient_contact_relation"]
          p_full_name: string
          p_gender?: Database["public"]["Enums"]["patient_gender"]
          p_idempotency_key: string
          p_phone?: string
        }
        Returns: Json
      }
      enroll_patient_portal_account: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      finalize_patient_visit: {
        Args: {
          p_clinic_id: string
          p_confirm_finalize: boolean
          p_expected_appointment_version: number
          p_expected_visit_version: number
          p_idempotency_key: string
          p_visit_id: string
        }
        Returns: Json
      }
      get_account_portal_status: {
        Args: Record<PropertyKey, never>
        Returns: {
          account_type: string
          can_create_clinic: boolean
          has_active_membership: boolean
          has_restricted_membership: boolean
          is_patient_only: boolean
        }[]
      }
      get_appointment_history: {
        Args: { p_appointment_id: string; p_clinic_id: string }
        Returns: {
          actor_display_name: string
          actor_role: string
          actor_type: string
          appointment_id: string
          appointment_version: number
          clinic_id: string
          created_at: string
          currency: string
          event_id: string
          event_type: Database["public"]["Enums"]["appointment_event_type"]
          new_appointment_date: string
          new_consultation_fee: number
          new_duration_minutes: number
          new_end_at: string
          new_patient_reschedule_count: number
          new_reschedule_count: number
          new_schedule_version: number
          new_start_at: string
          new_status: Database["public"]["Enums"]["appointment_status"]
          previous_appointment_date: string
          previous_consultation_fee: number
          previous_duration_minutes: number
          previous_end_at: string
          previous_patient_reschedule_count: number
          previous_reschedule_count: number
          previous_schedule_version: number
          previous_start_at: string
          previous_status: Database["public"]["Enums"]["appointment_status"]
          reason_code: Database["public"]["Enums"]["appointment_change_reason"]
          timezone: string
        }[]
      }
      get_appointment_queue_stub: {
        Args: { p_appointment_id: string; p_clinic_id: string }
        Returns: Json
      }
      get_appointment_visit_stub: {
        Args: { p_appointment_id: string; p_clinic_id: string }
        Returns: {
          can_open_clinical_workspace: boolean
          can_start_consultation: boolean
          clinic_today: string
          has_visit: boolean
          visit_code: string
          visit_finalized_at: string
          visit_id: string
          visit_started_at: string
          visit_status: Database["public"]["Enums"]["visit_status"]
        }[]
      }
      get_associable_clinic_doctors: {
        Args: { p_clinic_id: string }
        Returns: {
          clinic_member_id: string
          member_role: Database["public"]["Enums"]["clinic_role"]
          professional_name: string
          qualifications: string
          specialization: string
        }[]
      }
      get_clinic_appointment_details: {
        Args: { p_appointment_id: string; p_clinic_id: string }
        Returns: {
          appointment_code: string
          appointment_date: string
          appointment_duration_minutes: number
          booking_actor_type: string
          booking_source: Database["public"]["Enums"]["appointment_booking_source"]
          clinic_doctor_id: string
          clinic_id: string
          consultation_fee: number
          created_at: string
          created_by_name: string
          currency: string
          doctor_member_status: Database["public"]["Enums"]["clinic_member_status"]
          doctor_professional_name: string
          doctor_qualifications: string
          doctor_registration_council: string
          doctor_registration_number: string
          doctor_specialization: string
          doctor_status: Database["public"]["Enums"]["clinic_doctor_status"]
          end_at: string
          id: string
          patient_approximate_birth_year: number
          patient_code: string
          patient_date_of_birth: string
          patient_email: string
          patient_full_name: string
          patient_gender: Database["public"]["Enums"]["patient_gender"]
          patient_id: string
          patient_phone: string
          patient_status: Database["public"]["Enums"]["patient_status"]
          schedule_version: number
          start_at: string
          status: Database["public"]["Enums"]["appointment_status"]
          timezone: string
          updated_at: string
          version: number
        }[]
      }
      get_clinic_appointment_details_v2: {
        Args: { p_appointment_id: string; p_clinic_id: string }
        Returns: {
          appointment_code: string
          appointment_date: string
          appointment_duration_minutes: number
          booking_actor_type: string
          booking_source: Database["public"]["Enums"]["appointment_booking_source"]
          cancellation_reason_code: Database["public"]["Enums"]["appointment_change_reason"]
          cancelled_at: string
          cancelled_by_actor_type: string
          cancelled_by_name: string
          clinic_doctor_id: string
          clinic_id: string
          consultation_fee: number
          created_at: string
          created_by_name: string
          currency: string
          doctor_member_role: Database["public"]["Enums"]["clinic_role"]
          doctor_member_status: Database["public"]["Enums"]["clinic_member_status"]
          doctor_professional_name: string
          doctor_qualifications: string
          doctor_registration_council: string
          doctor_registration_number: string
          doctor_specialization: string
          doctor_status: Database["public"]["Enums"]["clinic_doctor_status"]
          end_at: string
          id: string
          last_reschedule_reason_code: Database["public"]["Enums"]["appointment_change_reason"]
          last_rescheduled_at: string
          last_rescheduled_by_actor_type: string
          last_rescheduled_by_name: string
          patient_approximate_birth_year: number
          patient_code: string
          patient_date_of_birth: string
          patient_email: string
          patient_full_name: string
          patient_gender: Database["public"]["Enums"]["patient_gender"]
          patient_id: string
          patient_phone: string
          patient_reschedule_count: number
          patient_status: Database["public"]["Enums"]["patient_status"]
          reschedule_count: number
          schedule_version: number
          start_at: string
          status: Database["public"]["Enums"]["appointment_status"]
          timezone: string
          updated_at: string
          version: number
        }[]
      }
      get_clinic_appointment_lifecycle_summary: {
        Args: { p_clinic_id: string }
        Returns: {
          clinic_id: string
          clinic_timezone: string
          clinic_today: string
          scope: string
          today_cancelled: number
          today_scheduled: number
          today_total: number
          upcoming_7_days_scheduled: number
        }[]
      }
      get_clinic_appointment_operational_summary: {
        Args: { p_clinic_id: string }
        Returns: {
          clinic_id: string
          clinic_timezone: string
          clinic_today: string
          scope: string
          today_cancelled: number
          today_completed: number
          today_in_progress: number
          today_scheduled: number
          today_total: number
          upcoming_7_days_scheduled: number
        }[]
      }
      get_clinic_appointment_operational_summary_v2: {
        Args: { p_clinic_id: string }
        Returns: {
          clinic_id: string
          clinic_timezone: string
          clinic_today: string
          scope: string
          today_cancelled: number
          today_checked_in: number
          today_completed: number
          today_in_progress: number
          today_no_show: number
          today_scheduled: number
          today_total: number
          upcoming_7_days_scheduled: number
        }[]
      }
      get_clinic_appointment_queue_stubs: {
        Args: { p_appointment_ids: string[]; p_clinic_id: string }
        Returns: Json
      }
      get_clinic_appointment_summary: {
        Args: { p_clinic_id: string }
        Returns: {
          clinic_id: string
          clinic_timezone: string
          clinic_today: string
          scope: string
          today_scheduled: number
          today_total: number
          upcoming_7_days_scheduled: number
        }[]
      }
      get_clinic_appointments: {
        Args: {
          p_booking_source?: Database["public"]["Enums"]["appointment_booking_source"]
          p_clinic_doctor_id?: string
          p_clinic_id: string
          p_cursor_id?: string
          p_cursor_start_at?: string
          p_end_date?: string
          p_page_size?: number
          p_patient_id?: string
          p_start_date?: string
          p_status?: Database["public"]["Enums"]["appointment_status"]
        }
        Returns: {
          appointment_code: string
          appointment_date: string
          appointment_duration_minutes: number
          booking_source: Database["public"]["Enums"]["appointment_booking_source"]
          clinic_doctor_id: string
          clinic_id: string
          consultation_fee: number
          created_at: string
          currency: string
          doctor_professional_name: string
          doctor_specialization: string
          doctor_status: Database["public"]["Enums"]["clinic_doctor_status"]
          end_at: string
          has_more: boolean
          id: string
          patient_code: string
          patient_full_name: string
          patient_id: string
          patient_phone: string
          patient_status: Database["public"]["Enums"]["patient_status"]
          schedule_version: number
          start_at: string
          status: Database["public"]["Enums"]["appointment_status"]
          timezone: string
          updated_at: string
        }[]
      }
      get_clinic_appointments_v2: {
        Args: {
          p_booking_source?: Database["public"]["Enums"]["appointment_booking_source"]
          p_clinic_doctor_id?: string
          p_clinic_id: string
          p_cursor_id?: string
          p_cursor_start_at?: string
          p_end_date?: string
          p_page_size?: number
          p_patient_id?: string
          p_start_date?: string
          p_status?: Database["public"]["Enums"]["appointment_status"]
        }
        Returns: {
          appointment_code: string
          appointment_date: string
          appointment_duration_minutes: number
          booking_source: Database["public"]["Enums"]["appointment_booking_source"]
          cancellation_reason_code: Database["public"]["Enums"]["appointment_change_reason"]
          cancelled_at: string
          clinic_doctor_id: string
          clinic_id: string
          consultation_fee: number
          created_at: string
          currency: string
          doctor_professional_name: string
          doctor_specialization: string
          doctor_status: Database["public"]["Enums"]["clinic_doctor_status"]
          end_at: string
          has_more: boolean
          id: string
          last_rescheduled_at: string
          patient_code: string
          patient_full_name: string
          patient_id: string
          patient_phone: string
          patient_reschedule_count: number
          patient_status: Database["public"]["Enums"]["patient_status"]
          reschedule_count: number
          schedule_version: number
          start_at: string
          status: Database["public"]["Enums"]["appointment_status"]
          timezone: string
          updated_at: string
        }[]
      }
      get_clinic_clinical_consultation_status: {
        Args: { p_clinic_id: string }
        Returns: {
          clinical_consultations_enabled: boolean
        }[]
      }
      get_clinic_doctor_details: {
        Args: { p_clinic_doctor_id: string; p_clinic_id: string }
        Returns: {
          appointment_duration: number
          avatar_url: string
          bio: string
          clinic_doctor_id: string
          clinic_id: string
          consultation_fee: number
          created_at: string
          currency: string
          doctor_status: Database["public"]["Enums"]["clinic_doctor_status"]
          is_own_profile: boolean
          member_role: Database["public"]["Enums"]["clinic_role"]
          member_status: Database["public"]["Enums"]["clinic_member_status"]
          online_booking_enabled: boolean
          professional_name: string
          qualifications: string
          registration_council: string
          registration_number: string
          schedule_version: number
          specialization: string
          updated_at: string
          years_of_experience: number
        }[]
      }
      get_clinic_doctor_schedule: {
        Args: { p_clinic_doctor_id: string; p_clinic_id: string }
        Returns: Json
      }
      get_clinic_doctors: {
        Args: { p_clinic_id: string }
        Returns: {
          appointment_duration: number
          avatar_url: string
          bio: string
          clinic_doctor_id: string
          clinic_id: string
          consultation_fee: number
          created_at: string
          currency: string
          doctor_status: Database["public"]["Enums"]["clinic_doctor_status"]
          is_own_profile: boolean
          member_role: Database["public"]["Enums"]["clinic_role"]
          member_status: Database["public"]["Enums"]["clinic_member_status"]
          online_booking_enabled: boolean
          professional_name: string
          qualifications: string
          registration_council: string
          registration_number: string
          schedule_version: number
          specialization: string
          updated_at: string
          years_of_experience: number
        }[]
      }
      get_clinic_patient_details: {
        Args: { p_clinic_id: string; p_patient_id: string }
        Returns: {
          address: string
          approximate_birth_year: number
          archived_at: string
          clinic_id: string
          clinic_timezone: string
          created_at: string
          created_by_name: string
          date_of_birth: string
          email: string
          emergency_contact_name: string
          emergency_contact_phone: string
          emergency_contact_relation: Database["public"]["Enums"]["patient_contact_relation"]
          full_name: string
          gender: Database["public"]["Enums"]["patient_gender"]
          id: string
          patient_code: string
          phone: string
          status: Database["public"]["Enums"]["patient_status"]
          updated_at: string
          updated_by_name: string
          version: number
        }[]
      }
      get_clinic_patients: {
        Args: {
          p_clinic_id: string
          p_cursor_created_at?: string
          p_cursor_id?: string
          p_page_size?: number
          p_search?: string
          p_status_filter?: Database["public"]["Enums"]["patient_status"]
        }
        Returns: {
          approximate_birth_year: number
          clinic_id: string
          created_at: string
          date_of_birth: string
          full_name: string
          gender: Database["public"]["Enums"]["patient_gender"]
          has_more: boolean
          id: string
          patient_code: string
          phone: string
          status: Database["public"]["Enums"]["patient_status"]
          updated_at: string
          version: number
        }[]
      }
      get_clinic_queue_board: {
        Args: {
          p_clinic_id: string
          p_eligible_limit?: number
          p_eligible_offset?: number
          p_queue_date?: string
          p_queue_id?: string
          p_token_limit?: number
          p_token_offset?: number
        }
        Returns: Json
      }
      get_clinic_queue_operations_status: {
        Args: { p_clinic_id: string }
        Returns: {
          queue_operations_enabled: boolean
        }[]
      }
      get_clinic_queues: { Args: { p_clinic_id: string }; Returns: Json }
      get_clinic_staff_directory: {
        Args: { p_clinic_id: string }
        Returns: {
          avatar_url: string
          clinic_id: string
          email: string
          full_name: string
          joined_at: string
          membership_id: string
          phone: string
          role: Database["public"]["Enums"]["clinic_role"]
          status: Database["public"]["Enums"]["clinic_member_status"]
          updated_at: string
          user_id: string
        }[]
      }
      get_clinical_consultation_launch_status: {
        Args: Record<PropertyKey, never>
        Returns: {
          global_launch_enabled: boolean
        }[]
      }
      get_doctor_available_slots: {
        Args: {
          p_clinic_doctor_id: string
          p_clinic_id: string
          p_end_date: string
          p_start_date: string
        }
        Returns: {
          clinic_timezone: string
          duration_minutes: number
          end_local_time: string
          schedule_source: string
          schedule_version: number
          slot_date: string
          slot_end_at: string
          slot_start_at: string
          start_local_time: string
        }[]
      }
      get_doctor_schedule_exceptions: {
        Args: {
          p_clinic_doctor_id: string
          p_clinic_id: string
          p_end_date: string
          p_start_date: string
        }
        Returns: Json
      }
      get_my_online_appointment_details: {
        Args: { p_appointment_id: string; p_clinic_id: string }
        Returns: {
          appointment_code: string
          appointment_date: string
          appointment_duration_minutes: number
          booking_source: Database["public"]["Enums"]["appointment_booking_source"]
          clinic_city: string
          clinic_id: string
          clinic_name: string
          clinic_slug: string
          clinic_state: string
          consultation_fee: number
          created_at: string
          currency: string
          doctor_professional_name: string
          doctor_qualifications: string
          doctor_specialization: string
          end_at: string
          id: string
          patient_code: string
          patient_full_name: string
          public_booking_contact_phone: string
          public_booking_display_address: string
          relationship_label: Database["public"]["Enums"]["patient_account_link_relation"]
          start_at: string
          status: Database["public"]["Enums"]["appointment_status"]
          timezone: string
        }[]
      }
      get_my_online_appointment_details_by_slug: {
        Args: { p_appointment_id: string; p_clinic_slug: string }
        Returns: {
          appointment_code: string
          appointment_date: string
          appointment_duration_minutes: number
          booking_source: Database["public"]["Enums"]["appointment_booking_source"]
          clinic_city: string
          clinic_id: string
          clinic_name: string
          clinic_slug: string
          clinic_state: string
          consultation_fee: number
          created_at: string
          currency: string
          doctor_professional_name: string
          doctor_qualifications: string
          doctor_specialization: string
          end_at: string
          id: string
          patient_code: string
          patient_full_name: string
          public_booking_contact_phone: string
          public_booking_display_address: string
          relationship_label: Database["public"]["Enums"]["patient_account_link_relation"]
          start_at: string
          status: Database["public"]["Enums"]["appointment_status"]
          timezone: string
        }[]
      }
      get_my_online_appointment_events: {
        Args: { p_appointment_id: string; p_clinic_id: string }
        Returns: {
          actor_display_name: string
          actor_type: string
          appointment_id: string
          appointment_version: number
          clinic_id: string
          created_at: string
          currency: string
          event_id: string
          event_type: Database["public"]["Enums"]["appointment_event_type"]
          new_appointment_date: string
          new_consultation_fee: number
          new_duration_minutes: number
          new_end_at: string
          new_patient_reschedule_count: number
          new_reschedule_count: number
          new_start_at: string
          new_status: Database["public"]["Enums"]["appointment_status"]
          previous_appointment_date: string
          previous_consultation_fee: number
          previous_duration_minutes: number
          previous_end_at: string
          previous_patient_reschedule_count: number
          previous_reschedule_count: number
          previous_start_at: string
          previous_status: Database["public"]["Enums"]["appointment_status"]
          reason_code: Database["public"]["Enums"]["appointment_change_reason"]
          timezone: string
        }[]
      }
      get_my_online_appointment_lifecycle_details: {
        Args: { p_appointment_id: string; p_clinic_id: string }
        Returns: {
          allow_patient_self_cancellation: boolean
          allow_patient_self_rescheduling: boolean
          appointment_code: string
          appointment_date: string
          appointment_duration_minutes: number
          booking_source: Database["public"]["Enums"]["appointment_booking_source"]
          cancellation_reason_code: Database["public"]["Enums"]["appointment_change_reason"]
          cancelled_at: string
          clinic_city: string
          clinic_doctor_id: string
          clinic_id: string
          clinic_name: string
          clinic_online_booking_enabled: boolean
          clinic_slug: string
          clinic_state: string
          consultation_fee: number
          created_at: string
          currency: string
          doctor_member_status: Database["public"]["Enums"]["clinic_member_status"]
          doctor_online_booking_enabled: boolean
          doctor_professional_name: string
          doctor_qualifications: string
          doctor_specialization: string
          doctor_status: Database["public"]["Enums"]["clinic_doctor_status"]
          end_at: string
          id: string
          last_reschedule_reason_code: Database["public"]["Enums"]["appointment_change_reason"]
          last_rescheduled_at: string
          max_patient_reschedules_per_appointment: number
          patient_cancellation_cutoff_minutes: number
          patient_code: string
          patient_full_name: string
          patient_reschedule_count: number
          patient_reschedule_cutoff_minutes: number
          patient_status: Database["public"]["Enums"]["patient_status"]
          public_booking_contact_phone: string
          public_booking_display_address: string
          relationship_label: Database["public"]["Enums"]["patient_account_link_relation"]
          reschedule_count: number
          schedule_version: number
          start_at: string
          status: Database["public"]["Enums"]["appointment_status"]
          timezone: string
          version: number
        }[]
      }
      get_my_online_appointment_lifecycle_details_by_slug: {
        Args: { p_appointment_id: string; p_clinic_slug: string }
        Returns: {
          allow_patient_self_cancellation: boolean
          allow_patient_self_rescheduling: boolean
          appointment_code: string
          appointment_date: string
          appointment_duration_minutes: number
          booking_source: Database["public"]["Enums"]["appointment_booking_source"]
          cancellation_reason_code: Database["public"]["Enums"]["appointment_change_reason"]
          cancelled_at: string
          clinic_city: string
          clinic_doctor_id: string
          clinic_id: string
          clinic_name: string
          clinic_online_booking_enabled: boolean
          clinic_slug: string
          clinic_state: string
          consultation_fee: number
          created_at: string
          currency: string
          doctor_member_status: Database["public"]["Enums"]["clinic_member_status"]
          doctor_online_booking_enabled: boolean
          doctor_professional_name: string
          doctor_qualifications: string
          doctor_specialization: string
          doctor_status: Database["public"]["Enums"]["clinic_doctor_status"]
          end_at: string
          id: string
          last_reschedule_reason_code: Database["public"]["Enums"]["appointment_change_reason"]
          last_rescheduled_at: string
          max_patient_reschedules_per_appointment: number
          patient_cancellation_cutoff_minutes: number
          patient_code: string
          patient_full_name: string
          patient_reschedule_count: number
          patient_reschedule_cutoff_minutes: number
          patient_status: Database["public"]["Enums"]["patient_status"]
          public_booking_contact_phone: string
          public_booking_display_address: string
          relationship_label: Database["public"]["Enums"]["patient_account_link_relation"]
          reschedule_count: number
          schedule_version: number
          start_at: string
          status: Database["public"]["Enums"]["appointment_status"]
          timezone: string
          version: number
        }[]
      }
      get_my_online_appointments: {
        Args: {
          p_cursor_id?: string
          p_cursor_start_at?: string
          p_filter_mode?: string
          p_limit?: number
        }
        Returns: {
          allow_patient_self_cancellation: boolean
          allow_patient_self_rescheduling: boolean
          appointment_code: string
          appointment_date: string
          appointment_duration_minutes: number
          booking_source: Database["public"]["Enums"]["appointment_booking_source"]
          cancellation_reason_code: Database["public"]["Enums"]["appointment_change_reason"]
          cancelled_at: string
          clinic_city: string
          clinic_doctor_id: string
          clinic_id: string
          clinic_name: string
          clinic_online_booking_enabled: boolean
          clinic_slug: string
          clinic_state: string
          consultation_fee: number
          created_at: string
          currency: string
          doctor_member_status: Database["public"]["Enums"]["clinic_member_status"]
          doctor_online_booking_enabled: boolean
          doctor_professional_name: string
          doctor_qualifications: string
          doctor_specialization: string
          doctor_status: Database["public"]["Enums"]["clinic_doctor_status"]
          end_at: string
          has_more: boolean
          id: string
          last_reschedule_reason_code: Database["public"]["Enums"]["appointment_change_reason"]
          last_rescheduled_at: string
          max_patient_reschedules_per_appointment: number
          patient_cancellation_cutoff_minutes: number
          patient_code: string
          patient_full_name: string
          patient_reschedule_count: number
          patient_reschedule_cutoff_minutes: number
          patient_status: Database["public"]["Enums"]["patient_status"]
          public_booking_contact_phone: string
          public_booking_display_address: string
          relationship_label: Database["public"]["Enums"]["patient_account_link_relation"]
          reschedule_count: number
          schedule_version: number
          start_at: string
          status: Database["public"]["Enums"]["appointment_status"]
          timezone: string
          version: number
        }[]
      }
      get_my_online_booking_patients: {
        Args: { p_clinic_id: string }
        Returns: {
          active_upcoming_count: number
          approximate_birth_year: number
          date_of_birth: string
          full_name: string
          gender: Database["public"]["Enums"]["patient_gender"]
          has_active_self_link: boolean
          link_id: string
          linked_at: string
          max_active_per_user: number
          patient_code: string
          patient_id: string
          phone: string
          relationship_label: Database["public"]["Enums"]["patient_account_link_relation"]
        }[]
      }
      get_my_online_reschedule_slots: {
        Args: {
          p_appointment_id: string
          p_clinic_id: string
          p_end_date: string
          p_start_date: string
        }
        Returns: {
          clinic_timezone: string
          consultation_fee: number
          currency: string
          duration_minutes: number
          end_local_time: string
          schedule_source: string
          schedule_version: number
          slot_date: string
          slot_end_at: string
          slot_start_at: string
          start_local_time: string
        }[]
      }
      get_online_booking_launch_status: {
        Args: Record<PropertyKey, never>
        Returns: {
          global_launch_enabled: boolean
        }[]
      }
      get_own_doctor_profile: {
        Args: Record<PropertyKey, never>
        Returns: {
          bio: string
          created_at: string
          id: string
          professional_name: string
          qualifications: string
          registration_council: string
          registration_number: string
          specialization: string
          updated_at: string
          years_of_experience: number
        }[]
      }
      get_patient_visit: {
        Args: {
          p_appointment_id?: string
          p_clinic_id: string
          p_visit_id?: string
        }
        Returns: Json
      }
      get_patient_visit_history: {
        Args: {
          p_clinic_id: string
          p_cursor_id?: string
          p_cursor_started_at?: string
          p_limit?: number
          p_patient_id: string
        }
        Returns: {
          active_prescription_code: string
          active_prescription_id: string
          amendment_count: number
          appointment_code: string
          appointment_id: string
          blood_group: Database["public"]["Enums"]["patient_blood_group"]
          chief_complaints: string
          clinic_doctor_id: string
          clinic_id: string
          confirmed_allergies: string
          diagnoses_summary: string[]
          doctor_name: string
          doctor_specialization: string
          finalized_at: string
          has_more: boolean
          investigations_count: number
          is_own_visit: boolean
          prescription_items_count: number
          primary_diagnosis: string
          recommended_follow_up_date: string
          started_at: string
          timezone: string
          visit_code: string
          visit_date: string
          visit_id: string
          visit_status: Database["public"]["Enums"]["visit_status"]
        }[]
      }
      get_public_clinic_booking_profile: {
        Args: { p_clinic_slug: string }
        Returns: {
          city: string
          clinic_id: string
          clinic_name: string
          clinic_slug: string
          clinic_today: string
          currency: string
          doctors: Json
          logo_url: string
          online_booking_max_active_per_user: number
          online_booking_max_days: number
          online_booking_min_lead_minutes: number
          online_booking_verification_mode: Database["public"]["Enums"]["online_verification_mode"]
          public_booking_contact_phone: string
          public_booking_display_address: string
          state: string
          timezone: string
        }[]
      }
      get_public_doctor_available_slots: {
        Args: {
          p_clinic_doctor_id: string
          p_clinic_slug: string
          p_end_date?: string
          p_start_date?: string
        }
        Returns: {
          clinic_timezone: string
          consultation_fee: number
          currency: string
          duration_minutes: number
          end_local_time: string
          schedule_version: number
          slot_date: string
          slot_end_at: string
          slot_start_at: string
          start_local_time: string
        }[]
      }
      get_queue_operations_launch_status: {
        Args: Record<PropertyKey, never>
        Returns: {
          global_launch_enabled: boolean
        }[]
      }
      get_queue_token_slip: {
        Args: { p_clinic_id: string; p_queue_token_id: string }
        Returns: Json
      }
      get_reschedule_available_slots: {
        Args: {
          p_appointment_id: string
          p_clinic_id: string
          p_end_date: string
          p_start_date: string
        }
        Returns: {
          clinic_timezone: string
          consultation_fee: number
          currency: string
          duration_minutes: number
          end_local_time: string
          schedule_source: string
          schedule_version: number
          slot_date: string
          slot_end_at: string
          slot_start_at: string
          start_local_time: string
        }[]
      }
      get_user_profile_integrity_summary: {
        Args: Record<PropertyKey, never>
        Returns: {
          auth_users_count: number
          checked_at: string
          missing_profiles_count: number
          orphan_profiles_count: number
          profiles_count: number
        }[]
      }
      get_visit_prescription: {
        Args: { p_clinic_id: string; p_prescription_id: string }
        Returns: Json
      }
      inspect_clinic_invitation: {
        Args: { p_token_hash: string }
        Returns: {
          clinic_name: string
          clinic_slug: string
          expires_at: string
          invitation_state: string
          role: Database["public"]["Enums"]["clinic_role"]
        }[]
      }
      mark_appointment_no_show: {
        Args: {
          p_appointment_id: string
          p_clinic_id: string
          p_expected_version: number
          p_idempotency_key: string
        }
        Returns: Json
      }
      mark_token_no_show: {
        Args: {
          p_clinic_id: string
          p_expected_token_version: number
          p_idempotency_key: string
          p_queue_token_id: string
        }
        Returns: Json
      }
      regenerate_clinic_invitation: {
        Args: {
          p_expires_in_hours?: number
          p_invitation_id: string
          p_new_token_hash: string
        }
        Returns: Json
      }
      replace_doctor_date_schedule: {
        Args: {
          p_clinic_doctor_id: string
          p_clinic_id: string
          p_exception_date: string
          p_expected_schedule_version: number
          p_mode: string
          p_reason_category?: Database["public"]["Enums"]["schedule_exception_reason"]
          p_windows?: Json
        }
        Returns: Json
      }
      replace_doctor_weekly_schedule: {
        Args: {
          p_clinic_doctor_id: string
          p_clinic_id: string
          p_expected_schedule_version: number
          p_intervals: Json
        }
        Returns: Json
      }
      reschedule_appointment: {
        Args: {
          p_appointment_id: string
          p_clinic_id: string
          p_expected_consultation_fee: number
          p_expected_duration_minutes: number
          p_expected_schedule_version: number
          p_expected_version: number
          p_idempotency_key: string
          p_new_start_at: string
          p_reason_code: Database["public"]["Enums"]["appointment_change_reason"]
        }
        Returns: Json
      }
      reschedule_my_online_appointment: {
        Args: {
          p_appointment_id: string
          p_clinic_id: string
          p_expected_consultation_fee: number
          p_expected_duration_minutes: number
          p_expected_schedule_version: number
          p_expected_version: number
          p_idempotency_key: string
          p_new_start_at: string
          p_reason_code: Database["public"]["Enums"]["appointment_change_reason"]
        }
        Returns: Json
      }
      revoke_clinic_invitation: {
        Args: { p_invitation_id: string }
        Returns: Json
      }
      save_visit_vitals: {
        Args: {
          p_bp_diastolic_mmhg?: number
          p_bp_systolic_mmhg?: number
          p_clinic_id: string
          p_expected_version: number
          p_height_cm?: number
          p_idempotency_key: string
          p_mode?: string
          p_notes?: string
          p_pulse_bpm?: number
          p_respiratory_rate?: number
          p_spo2_pct?: number
          p_temperature_c?: number
          p_visit_id: string
          p_void_reason?: string
          p_void_vital_id?: string
          p_weight_kg?: number
        }
        Returns: Json
      }
      start_patient_visit: {
        Args: {
          p_appointment_id: string
          p_clinic_id: string
          p_expected_appointment_version: number
          p_idempotency_key: string
        }
        Returns: Json
      }
      undo_check_in: {
        Args: {
          p_clinic_id: string
          p_expected_token_version: number
          p_idempotency_key: string
          p_queue_token_id: string
        }
        Returns: Json
      }
      update_clinic_appointment_policies: {
        Args: {
          p_allow_patient_self_cancellation: boolean
          p_allow_patient_self_rescheduling: boolean
          p_clinic_id: string
          p_expected_policy_version: number
          p_max_patient_reschedules_per_appointment: number
          p_patient_cancellation_cutoff_minutes: number
          p_patient_reschedule_cutoff_minutes: number
        }
        Returns: Json
      }
      update_clinic_doctor_settings: {
        Args: {
          p_appointment_duration: number
          p_clinic_doctor_id: string
          p_clinic_id: string
          p_consultation_fee: number
          p_expected_schedule_version?: number
          p_online_booking_enabled?: boolean
        }
        Returns: Json
      }
      update_clinic_doctor_status: {
        Args: {
          p_clinic_doctor_id: string
          p_clinic_id: string
          p_new_status: Database["public"]["Enums"]["clinic_doctor_status"]
        }
        Returns: Json
      }
      update_clinic_member_role: {
        Args: {
          p_membership_id: string
          p_new_role: Database["public"]["Enums"]["clinic_role"]
        }
        Returns: Json
      }
      update_clinic_member_status: {
        Args: {
          p_membership_id: string
          p_new_status: Database["public"]["Enums"]["clinic_member_status"]
        }
        Returns: Json
      }
      update_clinic_online_booking_settings: {
        Args: {
          p_clinic_id: string
          p_max_active_per_user?: number
          p_max_days?: number
          p_min_lead_minutes?: number
          p_online_booking_enabled: boolean
          p_public_booking_contact_phone?: string
          p_public_booking_display_address?: string
        }
        Returns: Json
      }
      update_clinic_queue_settings: {
        Args: {
          p_clinic_id: string
          p_display_name: string
          p_expected_config_version: number
          p_is_accepting_checkins: boolean
          p_is_active: boolean
          p_queue_id: string
          p_room_label: string
        }
        Returns: Json
      }
      update_doctor_profile: {
        Args: {
          p_bio?: string
          p_professional_name: string
          p_qualifications: string
          p_registration_council?: string
          p_registration_number?: string
          p_specialization: string
          p_years_of_experience?: number
        }
        Returns: Json
      }
      update_patient: {
        Args: {
          p_address?: string
          p_approximate_birth_year?: number
          p_clinic_id: string
          p_date_of_birth?: string
          p_email?: string
          p_emergency_contact_name?: string
          p_emergency_contact_phone?: string
          p_emergency_contact_relation?: Database["public"]["Enums"]["patient_contact_relation"]
          p_expected_version: number
          p_full_name: string
          p_gender?: Database["public"]["Enums"]["patient_gender"]
          p_patient_id: string
          p_phone?: string
        }
        Returns: Json
      }
      update_patient_status: {
        Args: {
          p_clinic_id: string
          p_expected_version: number
          p_new_status: Database["public"]["Enums"]["patient_status"]
          p_patient_id: string
        }
        Returns: Json
      }
      update_patient_visit_draft: {
        Args: {
          p_blood_group?: Database["public"]["Enums"]["patient_blood_group"]
          p_chief_complaints?: string
          p_clinic_id: string
          p_clinical_assessment?: string
          p_clinical_examination?: string
          p_confirmed_allergies?: string
          p_confirmed_medical_history?: string
          p_diagnoses?: Json
          p_expected_version: number
          p_follow_up_instructions?: string
          p_history_of_present_illness?: string
          p_idempotency_key: string
          p_investigations?: Json
          p_prescription_general_instructions?: string
          p_prescription_items?: Json
          p_recommended_follow_up_date?: string
          p_reported_allergies?: string
          p_reported_medical_history?: string
          p_treatment_plan?: string
          p_visit_id: string
        }
        Returns: Json
      }
    }
    Enums: {
      appointment_booking_source: "staff" | "walk_in" | "online"
      appointment_change_reason:
        | "patient_request"
        | "patient_schedule_conflict"
        | "other_personal_reason"
        | "doctor_unavailable"
        | "clinic_holiday_or_closure"
        | "clinic_schedule_adjustment"
        | "booked_in_error"
        | "duplicate_booking"
        | "administrative_cancellation"
        | "patient_requested_via_desk"
      appointment_event_type:
        | "created"
        | "rescheduled"
        | "cancelled"
        | "consultation_started"
        | "consultation_completed"
        | "checked_in"
        | "check_in_cancelled"
        | "marked_no_show"
      appointment_status:
        | "scheduled"
        | "checked_in"
        | "in_progress"
        | "completed"
        | "cancelled"
        | "no_show"
      clinic_doctor_status: "active" | "inactive" | "suspended"
      clinic_member_status: "active" | "inactive" | "suspended"
      clinic_role: "owner" | "manager" | "doctor" | "receptionist"
      clinic_status: "active" | "inactive" | "suspended"
      diagnosis_certainty: "provisional" | "confirmed"
      diagnosis_type: "primary" | "secondary"
      investigation_category:
        | "laboratory"
        | "imaging"
        | "diagnostic_procedure"
        | "other"
      investigation_urgency: "routine" | "urgent"
      invitation_status: "pending" | "accepted" | "revoked" | "expired"
      online_verification_mode: "email_otp"
      patient_account_link_relation:
        | "self"
        | "parent"
        | "spouse"
        | "child"
        | "sibling"
        | "guardian"
        | "other"
      patient_account_link_status: "active" | "revoked"
      patient_blood_group:
        | "A+"
        | "A-"
        | "B+"
        | "B-"
        | "AB+"
        | "AB-"
        | "O+"
        | "O-"
        | "unknown"
      patient_contact_relation:
        | "parent"
        | "spouse"
        | "child"
        | "sibling"
        | "guardian"
        | "other"
      patient_gender: "male" | "female" | "other" | "prefer_not_to_say"
      patient_status: "active" | "archived"
      prescription_status: "draft" | "issued" | "superseded"
      queue_event_type:
        | "checked_in"
        | "called"
        | "skipped"
        | "requeued"
        | "priority_adjusted"
        | "consultation_started"
        | "completed"
        | "cancelled"
        | "marked_no_show"
      queue_priority_reason:
        | "urgent_clinical"
        | "senior_or_mobility"
        | "pediatric_infant"
        | "returning_after_skip"
        | "operational_adjustment"
      queue_token_status:
        | "waiting"
        | "called"
        | "skipped"
        | "in_consultation"
        | "completed"
        | "cancelled"
        | "no_show"
      schedule_exception_reason:
        | "doctor_leave"
        | "clinic_holiday"
        | "partial_leave"
        | "extra_hours"
        | "schedule_override"
      schedule_exception_type: "full_day_off" | "custom_window"
      visit_status: "draft" | "finalized"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      appointment_booking_source: ["staff", "walk_in", "online"],
      appointment_change_reason: [
        "patient_request",
        "patient_schedule_conflict",
        "other_personal_reason",
        "doctor_unavailable",
        "clinic_holiday_or_closure",
        "clinic_schedule_adjustment",
        "booked_in_error",
        "duplicate_booking",
        "administrative_cancellation",
        "patient_requested_via_desk",
      ],
      appointment_event_type: [
        "created",
        "rescheduled",
        "cancelled",
        "consultation_started",
        "consultation_completed",
        "checked_in",
        "check_in_cancelled",
        "marked_no_show",
      ],
      appointment_status: [
        "scheduled",
        "checked_in",
        "in_progress",
        "completed",
        "cancelled",
        "no_show",
      ],
      clinic_doctor_status: ["active", "inactive", "suspended"],
      clinic_member_status: ["active", "inactive", "suspended"],
      clinic_role: ["owner", "manager", "doctor", "receptionist"],
      clinic_status: ["active", "inactive", "suspended"],
      diagnosis_certainty: ["provisional", "confirmed"],
      diagnosis_type: ["primary", "secondary"],
      investigation_category: [
        "laboratory",
        "imaging",
        "diagnostic_procedure",
        "other",
      ],
      investigation_urgency: ["routine", "urgent"],
      invitation_status: ["pending", "accepted", "revoked", "expired"],
      online_verification_mode: ["email_otp"],
      patient_account_link_relation: [
        "self",
        "parent",
        "spouse",
        "child",
        "sibling",
        "guardian",
        "other",
      ],
      patient_account_link_status: ["active", "revoked"],
      patient_blood_group: [
        "A+",
        "A-",
        "B+",
        "B-",
        "AB+",
        "AB-",
        "O+",
        "O-",
        "unknown",
      ],
      patient_contact_relation: [
        "parent",
        "spouse",
        "child",
        "sibling",
        "guardian",
        "other",
      ],
      patient_gender: ["male", "female", "other", "prefer_not_to_say"],
      patient_status: ["active", "archived"],
      prescription_status: ["draft", "issued", "superseded"],
      queue_event_type: [
        "checked_in",
        "called",
        "skipped",
        "requeued",
        "priority_adjusted",
        "consultation_started",
        "completed",
        "cancelled",
        "marked_no_show",
      ],
      queue_priority_reason: [
        "urgent_clinical",
        "senior_or_mobility",
        "pediatric_infant",
        "returning_after_skip",
        "operational_adjustment",
      ],
      queue_token_status: [
        "waiting",
        "called",
        "skipped",
        "in_consultation",
        "completed",
        "cancelled",
        "no_show",
      ],
      schedule_exception_reason: [
        "doctor_leave",
        "clinic_holiday",
        "partial_leave",
        "extra_hours",
        "schedule_override",
      ],
      schedule_exception_type: ["full_day_off", "custom_window"],
      visit_status: ["draft", "finalized"],
    },
  },
} as const
