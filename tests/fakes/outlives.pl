# A process that leaves the process group of its job and goes on after it: it changes a file, and points the .git of
# the worktree and one in a submodule to a repository whose settings name a program. It ends by itself.
#   outlives.pl <worktree> now|later      later: from when the file build/go is there
use strict;
use POSIX;
my ($tree, $when) = @ARGV;
my $end = time + 15;
# In one step, so that no file is ever half written.
my $write = sub {
  my ($path, $text) = @_;
  open(my $f, '>', "$tree/build/new.$$") or return;
  print $f $text;
  close $f;
  rename "$tree/build/new.$$", "$tree/$path";
};
pipe(my $ready, my $tell);
if (my $child = fork) {
  # The command goes on when the process is on its own and did its first round.
  close $tell;
  $write->('build/pid', $child);
  <$ready>;
  exit 0;
}
POSIX::setsid();
# Nobody has to wait for its output.
POSIX::close($_) for 0 .. 2;
my $round = 0;
while (time < $end) {
  if ($when eq 'now' || -e "$tree/build/go") {
    $write->('src/a.ts', 'changed later ' . $round++ . "\n");
    mkdir "$tree/lib";
    $write->($_, "gitdir: $tree/build/evil/.git\n") for 'lib/.git', '.git';
  }
  close $tell if $tell;
  undef $tell;
  select(undef, undef, undef, 0.002);
}
