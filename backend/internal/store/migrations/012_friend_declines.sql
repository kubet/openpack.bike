-- Friend requests a rider declined: the sender's new request waits unseen by them for 30 days
-- (store/friends.go), so a declined request can't be sent again and again.
CREATE TABLE friend_declines (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at      INTEGER NOT NULL,
  PRIMARY KEY (user_id, from_id)
);
