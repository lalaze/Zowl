CREATE TABLE `recurring_expense_occurrences` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`recurring_expense_id` text NOT NULL,
	`due_date` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`result_transaction_id` text,
	`auto_link_allowed` integer DEFAULT true NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`recurring_expense_id`) REFERENCES `recurring_expenses`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`result_transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `recurring_rule_due` ON `recurring_expense_occurrences` (`recurring_expense_id`,`due_date`);--> statement-breakpoint
CREATE UNIQUE INDEX `recurring_result` ON `recurring_expense_occurrences` (`result_transaction_id`) WHERE "recurring_expense_occurrences"."result_transaction_id" is not null;--> statement-breakpoint
CREATE INDEX `recurring_user_status` ON `recurring_expense_occurrences` (`user_id`,`status`,`due_date`);--> statement-breakpoint
CREATE TABLE `recurring_expenses` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`merchant_name` text,
	`amount_minor` integer,
	`category_id` text,
	`cadence` text NOT NULL,
	`day_of_month` integer NOT NULL,
	`month_of_year` integer,
	`next_due_date` text NOT NULL,
	`paused_at` text,
	`archived_at` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "recurring_amount" CHECK("recurring_expenses"."amount_minor" > 0),
	CONSTRAINT "recurring_day" CHECK("recurring_expenses"."day_of_month" between 1 and 31),
	CONSTRAINT "recurring_month" CHECK(
    ("recurring_expenses"."cadence" = 'monthly' and "recurring_expenses"."month_of_year" is null) or
    ("recurring_expenses"."cadence" = 'yearly' and "recurring_expenses"."month_of_year" is not null and "recurring_expenses"."month_of_year" between 1 and 12)
  )
);
--> statement-breakpoint
CREATE INDEX `recurring_user_due` ON `recurring_expenses` (`user_id`,`next_due_date`);