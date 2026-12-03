CREATE INDEX "admin_sessions_active_global_idx" ON "admin_sessions" USING btree ("revoked_at","expires_at");--> statement-breakpoint
CREATE INDEX "admin_sessions_expires_at_idx" ON "admin_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "security_audit_logs_status_time_idx" ON "security_audit_logs" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "user_sessions_expires_at_idx" ON "user_sessions" USING btree ("expires_at");