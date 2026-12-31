# A process that is another one every few moments, so that nobody can end it by its number. It ends by itself.
use strict;
use POSIX;
$| = 1;
print "up\n";
my $end = time + 15;
while (time < $end) {
  my $child = fork;
  last unless defined $child;
  POSIX::_exit(0) if $child;
  POSIX::setsid();
}
